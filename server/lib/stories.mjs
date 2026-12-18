// Stories (GET /api/stories): the Discover coin rows grouped by what they have in common, so a reader sees who posted
// and how many coins and buyers gathered around it. Pure: rows and look-ups in, plain objects out; no index, no sqlite,
// no clock of its own. lib/coinrows.mjs picks the candidate rows (the trending rules) and hands them over in rank order.
//
// In order:
// 1. The bot-dust floor (dustWhy): dust rows leave the cards and the loose list and are returned apart with a reason.
// 2. Labels. Each coin left gets every story it belongs to, each a label keyed like the story (storyKey below):
//    - the X post it links, when that post's handle and text are stored and may be shown, whatever its parent;
//    - its family, when that family is waking up (live, not silent; `wakes`) and its parent is not a wide one
//      (`wideOf`: a pair coin with WIDE_PARENT_KIDS+ children or WIDE_PARENT_LAUNCHES_24H+ launched in a day,
//      lib/wakeups.mjs: WBTC, USDC, PUMP, a stock token, a new launchpad pair; its children share a trading pair, not a
//      story): the family's own label (the parent's mint). The post the family's
//      Discover card shows is NOT given to its coins: a post labels only the coins that link it themselves, so one
//      chosen post never glues a family's other coins to its story. The family's parent coin itself carries the family
//      label too, when a coin of the family is on the page (alone it would join nothing);
//    - with narrative tags (lib/narrtags.mjs: a language model's reading of the coins' public text, which can be wrong):
//      its narrative, when two or more coins on the page share it (copies folded count once); or, with `subjectOf`, its
//      subject ("t:..."), when its narrative is one of two or more narratives of one story subject (subjects/table.json,
//      not quiet) on the page. A coin carries at most one of the two.
//    - with story links (`links`, lib/story-links.mjs; STORY_LINKS=on): a specific named thing ("e:<id>") two or more of
//      its coins carry by a checked ref or parody (an umbrella makes none), and a parent coin in a story with its
//      children launched since that story began ("c:<parent mint>"). Without `links` there are none.
//    - with burst links (`bursts`, lib/burst-links.mjs; BURST_LINKS=on): a word stem several deployers launched coins
//      with in the last minutes, beyond its baseline share ("b:<stem>"): 2+ coins (copies folded) from 2+ deployers that
//      carry it in the name on the page make the label, coins whose description or shown post has it join it. Without
//      `bursts` there are none.
//    - with same-name labels (`sameName` "on"; SAME_NAME, docs/SAME-NAME-SPEC.md): coins with the same name and ticker
//      (twinKey: each NFKC-normalised, lower-cased, only letters, marks and digits kept; a name of 2+ characters and a
//      ticker): 2+ coins (copies folded) of one key make the label "w:<name>|<ticker>", whatever their parents. Dust
//      makes none. "shadow" groups a second time with them and only counts what would change (`stats.sameName`).
//    - By name (2d): a coin of no label that the tagger has not read yet joins the card of the one narrative or subject
//      whose title names it, as a guest (marked `byName`): it carries no label, counts in no part, and is never
//      remembered (6), so its own tag decides each build; answered "none", it is loose.
//    Each coin in a card says why it is there (`why: { how, ref }` on its row, step 4b below).
// 3. The chaining guard. Tags can be wrong, so one coin must not glue two stories together. For each narrative,
//    subject, named-thing, burst, same-name or child label L: the groups that all the OTHER labels make (as labelled, before any cut). A group that holds exactly
//    ONE coin of L (copies folded) is a lone bridge, and is cut there (that coin loses L and stays with its group), when
//    that group has two or more other coins AND what L would join it to (L's coins of no other label, plus the other
//    groups L touches, whole) is two or more coins: both sides are stories of their own. So a 2-coin narrative whose
//    coins sit in two big post stories joins neither, and a small post holding one coin of each of two big narratives
//    glues neither to it. One shared name or one child likewise never glues two stories; two independent links do (one
//    same-name pair between two cards of 2+ other coins each stays apart, `stats.sameName.guardCut`; two pairs join).
//    Same-name labels are left out of the groups the other labels are read against, so a pair never costs a coin its own card. Such
//    a label with fewer than two coins left is dropped. Every label is read
//    against the same uncut labels, so the result does not depend on their order. (2d runs after it.)
// 3b. Identities (Nov 30). A story has an identity when one of its coins links an X post of its own (that may be shown)
//    or it is a narrative or subject label (two or more coins share the tag). Those strong links (and copies, which are
//    one coin; same-name coins, which read as one coin too, so a coin alone on its own post joins its namesake's story;
//    and a child or waking-family coin whose own post names its parent coin, by its ticker as a word or its
//    whole name: that post is about the parent's story) make the identities. Every weaker link (a waking family's post,
//    a family, a child, a named thing, a burst word, and a prior card of the memory with its key's live label) is then
//    read in order (prior cards, families, children, named things, bursts; most coins first, then the key) and may join
//    the coins it holds only while they hold one identity at most: when they hold two or more, the link stays with one
//    side (its own posts' identity; else the parent's, for a family or a child; else the side holding most of its coins,
//    for a burst the most coins named for the word; a tie: none), and each coin of another identity loses that link (a
//    prior card lets it go). Coins of no identity always go with the link. So two stories that each have their own post
//    or confirmed narrative are never glued by a weaker link; the coin cut stays with its own story, or is loose when it
//    has none left. `stats.bridges: { cut, held }` (present when any): links cut, prior-card holds let go.
// 4. Linking: coins that share any label are joined (union-find); each connected group with a label is one card, the
//    coins of no label are the loose list. The card's primary story (its kind, key and title fields) is chosen by a fixed
//    precedence: subject > narrative > named thing > burst > post > same name > family > child (KIND_RANK); among labels of one kind, the one carried by the most
//    coins (copies folded), then the most 5-minute buyers, then the key. 4b. Every coin of a card has a `why`: its first
//    label by the same precedence ("post": a post it links itself, ref the handle; "family": its waking family, ref the
//    ticker; "narrative" / "subject": ref the title; "entity" / "parody": the named thing it names or whose ticker its
//    name spells out, ref its name; "burst": named for (or its text says) a bursting word, ref the word as written (the stem stays the key and the memory's ref);
//    "twin": the same name and ticker as another coin of the card, ref the name as written (the key's "<name>|<ticker>" is the memory's ref); "child": priced
//    in the parent, launched during its story, ref the parent's ticker;
//    the parent itself "family"), else "name" (a guest), else "held" (only its prior card holds it,
//    ref the reason it was remembered for). A coin with none leaves the card for the loose list (`stats.noWhy`, 0 by
//    construction). A card of two or more stories lists them all in
//    `keys` (primary first) and `parts`; the 5-minute series files each coin under ONE key (coinStoryKey), so a card's
//    attention and chart sum its `keys` (lib/attention.mjs). A narrative is context for the reader: nothing here ranks
//    or rates it.
// 5. Inside a card and inside the loose list, coins with the same ticker and the same image fold into one row: the one
//    with the most liquidity leads and lists the others as `copies`. Nothing here says which one came first or which
//    one is "the" coin: the lead is only the deepest pool. 5b. A loose or dust coin with the ticker and image of a card's
//    coin (copyKey) is folded under that coin as a copy (a dust one marked `dust` with its reason), in the first card
//    that has one in the order the cards are returned (most 5-minute buyers before the fold, then coins, then the key;
//    the final rank, lib/coinrows.mjs rankOne, reads the folded cards, so it cannot pick): a copy of a story's coin
//    belongs to that story, not to the list of single coins. A dust copy is shown only: it adds nothing to the card's
//    buyers, coins or new / older counts (the dust floor keeps bot-dust buyers out of every rank).
// 6. Sticky groups (`sticky`, lib/story-memory.mjs; lib/coinrows.mjs keeps one memory per timeframe, in memory only, so
//    a restart starts empty and the first build groups afresh). Only coins with a firm reason are remembered, with that
//    reason (how, the post it linked, its family's parent, its narrative tag); a guest by name never is. Each coin
//    remembered in a card adds one more link, its prior card's key, joined in step 4 like any label and never cut, while
//    its reason still stands: a "post" coin still links that post and it may be shown; a "family" coin has the same
//    parent; a "narrative" / "subject" coin's tag is still that narrative (or one of the subject's), or it has not been
//    read again; a "twin" coin (like a burst coin) while another coin with its same-name key is on the page (dust aside,
//    copies folded). A tag read to another narrative or to none, or another post linked, lets it go (`stats.released`): it
//    is placed afresh. Its reason must stand on that card too: while the card's story stands, a coin that does not carry
//    that story itself is held only while another coin of the card carries the coin's own reason now, else it is let go
//    the same way (a coin once bridged in by a coin now gone is never held under a story it has nothing to do with).
//    So a coin stays in its card while it is listed and its reason stands: a new tag, post or wake-up
//    may ADD coins to a card or MERGE two cards. In the
//    chaining guard (3) the prior cards are groups of their own, and a coin held in one is a bridge candidate on ANY label
//    of another key (a post or family too): one coin's new link does not glue its card to another story, and the guard
//    never cuts a coin from a label of its own card's key. A card holding coins of prior cards keeps the key of the
//    oldest of them whose story still stands (first placed, then the key) whatever the precedence; that story leads it
//    (its live label, else the story as the memory has it, `head`, e.g. a narrative whose other coins were re-read).
//    A remembered story stands only while a coin of the card carries its evidence now (the post it links, or its waking
//    family's post; the family's parent; its tag, or for an unread coin the tag it is held for; the named thing; the
//    bursting word): a head no coin carries never heads a card (`stats.headsDropped`). Its coins still keep together;
//    the card's key and head then come from its own labels by the precedence, else (held coins only) from the reason
//    the runner (largest market cap, then buyers, then mint) was held for: those coins join that reason's live label
//    (or its prior card, or the other dropped cards with the same reason) in step 3, else lead a card under the
//    reason's own key. A dropped story's key never names a card of another head (a key is its story: the series, the
//    join with its label when it comes back); a key another card has passes to the next coin's reason, and a card
//    whose coins' holds say nothing usable leaves them loose. The other stories follow
//    in `keys` / `parts`, so the 5-minute series still sums every member story (lib/attention.mjs cardAttention reads
//    `keys`; a coin held only by its prior card counts there when the series files it under one of them). A narrative
//    card keeps the post it shows while a coin of the card still links it. Stickiness ends when a coin has not been in
//    a card for 60 min, when the card's key has carried no label for 6 h, or, for a post card, as soon as its post may
//    not be shown any more (gone): those coins are placed afresh. Dust leaves cards as always (1). Without
//    memory (or an empty one) the result is exactly as described above.
// The numbers state what was measured. A card's `buyers5m` is the sum of its coins' 5-minute buyers (a wallet that
// bought two of them counts twice), copies included; `coinsN` counts every coin of the card, copies included.
import { PAPER_RATIO, TINY_USD, byMint } from "./rowshared.mjs";
import { postTime, postUrl } from "./narrative.mjs";
import { fitTitle, fitName, fitsPrepared } from "./narrtags.mjs";
import { wordCount } from "./post-lines.mjs";
import { linkLabels, diffGroupings } from "./story-links.mjs";
import { burstLabels, textStems, affixCarrier, BURST_LINK_DEFAULTS } from "./burst-links.mjs";
import { performance } from "node:perf_hooks";
import { drain } from "./sliced.mjs";

/** Dust rows a body lists at most (every card and every loose row is listed: the page pages them). */
export const DUST_MAX = 30;

/** A coin counts as new for this long after its creation (s): a narrative card's `isNew`, `newN` and `olderN`. */
export const NEW_S = 3_600;

const pos = (x) => typeof x === "number" && Number.isFinite(x) && x > 0;

// ---------------------------------------------------------------- story keys
// One key per story, the same in the cards below, in the 5-minute series (lib/attention.mjs, table story_buckets) and in
// GET /api/story-series/:key:
// - a narrative card: "n:<narrative id>" (digits after "n:");
// - a post card: the X post id (snowflake digits, as in the post's URL);
// - a family card: the parent's mint (base58);
// - a subject block: "t:<subject>" (subjects/table.json). It has no series of its own yet: parseStoryKey rejects it, and
//   the 5-minute close files a block's coins under their narrative, post or family as before.
// - with story links (lib/story-links.mjs, STORY_LINKS=on): a named thing "e:<entity id>" and a parent coin's children
//   "c:<parent mint>". Neither has a series of its own: parseStoryKey rejects both, and the 5-minute close files their
//   coins under their narrative, post or family as before (a card's attention sums the `keys` it can read).
// - with burst links (lib/burst-links.mjs, BURST_LINKS=on): a bursting word stem "b:<stem>". No series of its own either:
//   parseStoryKey rejects it.
// - with same-name labels (SAME_NAME=on): "w:<name>|<ticker>" (twinKey). No series of its own: parseStoryKey rejects it,
//   as a burst's.
// - with story cards (STORY_CARDS=on, lib/story-cards.mjs trendingPass): "x:<sx story id>", a card made of loose coins of
//   one story index story; joined AFTER this grouping (a hard link wins over a model's split, the chaining guard does not
//   read it), so it is no label kind here and has no KIND_RANK. No series of its own: parseStoryKey rejects it.
// The three never collide: an id has only digits, a mint has letters, "n:" has a colon.
// The series also keeps one row per 5 minutes under SITE_KEY ("*"), the whole site, which is never a card.
const NARR_KEY_RE = /^n:[1-9]\d{0,11}$/, POST_KEY_RE = /^[1-9]\d{0,18}$/, MINT_KEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const SITE_KEY = "*";
/** The key of a story: `kind` "narrative" (id: the narrative id), "post" (id: the post id) or "family" (id: the parent mint). */
export function storyKey(kind, id) {
  if (kind === "narrative") return `n:${id}`;
  if (kind === "post" || kind === "family") return String(id);
  if (kind === "entity") return `e:${id}`;
  if (kind === "child") return `c:${id}`;
  if (kind === "burst") return `b:${id}`;
  if (kind === "twin") return `w:${id}`;
  if (kind === "x") return `x:${id}`; // STORY_CARDS (lib/story-cards.mjs): a story index story, joined after the grouping
  throw new Error(`unknown story kind ${kind}`);
}
/** `{ kind, id }` of a story key (a narrative id as a number), or null for anything else (SITE_KEY included). */
export function parseStoryKey(key) {
  if (typeof key !== "string") return null;
  if (NARR_KEY_RE.test(key)) return { kind: "narrative", id: Number(key.slice(2)) };
  if (POST_KEY_RE.test(key)) return { kind: "post", id: key };
  if (MINT_KEY_RE.test(key)) return { kind: "family", id: key };
  return null;
}
/**
 * The story a coin's trade is filed under, by the cards' own precedence (groupStories below): its narrative when that
 * narrative holds 2+ coins (`narrativeCoins`: the caller's count of them; lib/attention.mjs passes 2 while the narrative
 * is "on": 2+ of its non-dust coins, copies folded, with a $1+ buyer in the last hour, held an hour after); else the post it links, when that post may be shown (`postOk`); else its
 * family, when that family is waking (live, not silent: `family` given), (its parent not a wide one), under the parent's
 * mint (the family's chosen post labels only the coins that link it: groupStories); else null (no story). Pure.
 */
export function coinStoryKey({ narrativeId = null, narrativeCoins = 0, postId = null, postOk = false, family = null } = {}) {
  if (narrativeId != null && narrativeCoins >= 2) return storyKey("narrative", narrativeId);
  if (postId != null && postOk) return storyKey("post", postId);
  if (family?.mint) return storyKey("family", family.mint);
  return null;
}

/**
 * Why a row is bot dust, or null: "paper" for a market cap over PAPER_RATIO times its real liquidity (only with a
 * known liquidity above zero), "tiny" for under TINY_USD of volume per buyer over the timeframe (only with a buyer).
 */
export function dustWhy(row) {
  if (pos(row?.liqUsd) && pos(row.mcapUsd) && row.mcapUsd > PAPER_RATIO * row.liqUsd) return "paper";
  const b = row?.tf?.buyers, v = row?.tf?.volUsd;
  if (pos(b) && typeof v === "number" && Number.isFinite(v) && v / b < TINY_USD) return "tiny";
  return null;
}

/** What two rows must share to fold: the ticker (trimmed, any case) and the image. Null for a row without either. */
export function copyKey(row) {
  const s = typeof row?.symbol === "string" ? row.symbol.trim().toLowerCase() : "";
  return s && typeof row.image === "string" && row.image ? `${s}\n${row.image}` : null;
}

/**
 * SAME_NAME (docs/SAME-NAME-SPEC.md): a coin's name or ticker as the same-name key reads it: NFKC-normalised, lower-cased,
 * every character but letters, combining marks and digits removed (marks stay, so Thai keeps its vowels). "" for none.
 */
export function twinPart(s) {
  return typeof s === "string" ? s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "") : "";
}
/** The same-name key of a row, "w:<name>|<ticker>" (twinPart of each), or null: a name under 2 characters, no ticker. */
export function twinKey(row) {
  const n = twinPart(row?.name), s = twinPart(row?.symbol);
  return [...n].length >= 2 && s ? `w:${n}|${s}` : null;
}
/** SAME_NAME modes (lib/config.mjs): off, shadow (counted, the page unchanged), on. */
export const SAME_NAME_MODES = Object.freeze(["off", "shadow", "on"]);

const liq = (r) => (pos(r.liqUsd) ? r.liqUsd : 0);
/** A row's market cap, 0 when unknown: the card's runner is the coin with the largest. */
const mcapOf = (r) => (pos(r.mcapUsd) ? r.mcapUsd : 0);
/** Deepest pool first, then most 5-minute buyers, then the mint. */
const byDepth = (a, b) => liq(b) - liq(a) || (b.buyers5m ?? 0) - (a.buyers5m ?? 0) || byMint(a.mint, b.mint);

/**
 * `rows` (in rank order) with same-ticker same-image coins folded into one row each: the lead (most liquidity) stands
 * where the best-ranked of them stood and gets `copies: [{ mint, createdAt, firstSeenAt, liqUsd, buyers5m, buyers }]`
 * (`buyers`: the copy's buyers over the row's timeframe, its `tf.buyers`), deepest first. A row that folds nothing is returned as it came (no `copies`). The input rows are not changed.
 */
export function foldCopies(rows) {
  const groups = new Map(), order = [];
  for (const r of rows) {
    const k = copyKey(r);
    let g = k == null ? null : groups.get(k);
    if (!g) { g = [r]; order.push(g); if (k != null) groups.set(k, g); } else g.push(r);
  }
  return order.map((g) => {
    if (g.length === 1) return g[0];
    const [lead, ...rest] = [...g].sort(byDepth);
    return { ...lead, copies: rest.map((r) => ({ mint: r.mint, createdAt: r.createdAt ?? null, firstSeenAt: r.firstSeenAt ?? null, liqUsd: r.liqUsd ?? null, buyers5m: r.buyers5m ?? 0, buyers: r.tf?.buyers ?? 0 })) };
  });
}

/** The 5-minute buyers of folded rows, copies included, and how many coins they are. A dust copy (5b, `dust`) is shown only: it counts in neither. */
export function totals(rows) {
  let buyers5m = 0, coinsN = 0;
  for (const r of rows) {
    buyers5m += r.buyers5m ?? 0; coinsN++;
    for (const c of r.copies ?? []) if (!c.dust) { buyers5m += c.buyers5m ?? 0; coinsN++; }
  }
  return { buyers5m, coinsN };
}

/** The precedence of a card's primary story over the labels of its coins (lower first): see groupStories. */
export const KIND_RANK = Object.freeze({ subject: 0, narrative: 1, entity: 2, burst: 3, post: 4, twin: 5, family: 6, child: 7 });
/** The label kinds the chaining guard reads (a tag or a link can be wrong, a name can be shared by chance; a post or a family is what the coin links). */
const GUARDED = new Set(["narrative", "subject", "entity", "burst", "twin", "child"]);

/**
 * The stories of `rows` (coin rows in rank order, each with `parent: { mint } | null`).
 * `postIdOf(row)`: the id of the X post the coin links, or null. `postOf(id)`: `{ handle, text }` when that post's
 * handle and text are stored and may be shown, else null (not fetched, gone). `wakes`: parent mint →
 * `{ mint, symbol, image, startedAt, postId }` for the families waking up now (live, not silent; `postId`: the post the
 * family's card shows, or null). `nowMs`: the clock a post's time is checked against.
 *
 * Returns `{ cards, loose, dust, hidden: { dust, cards: 0, loose: 0 } }`:
 * - `cards`: `{ kind: "post" | "family", key, post: { id, handle, text, at, url } | null, family: { mint, symbol, image,
 *   startedAt } | null, buyers5m, coinsN, coins }`, every card, most `buyers5m` first, then `coinsN`, then `key` (the
 *   caller ranks them again with the loose rows on one list). `key` is the post id or the family's mint; `post.at` is
 *   when the post was made (unix s, from its id; null when the id carries no time).
 * - `loose`: every folded row of no card. `hidden.cards` and `hidden.loose` are 0 (kept for older pages: nothing is cut).
 *   With `keepAll`, also `all` (the same cards) and `looseAll` (the same loose rows), for callers that read those names.
 *   `dust`: the dust rows with `reason`, at most DUST_MAX; `hidden.dust` counts all of them. A loose or dust coin with
 *   a card coin's ticker and image is a copy in that card (5b), in neither list.
 * - A card made of two or more stories (the linking step, head of the file) also has `keys`: every member story's key,
 *   the primary's (`key`) first, then by the same precedence; and `parts: [{ kind: "subject" | "narrative" | "post" |
 *   "family", key, title, coinsN, buyers5m }]` in the same order (`title`: the narrative's or subject's title, the
 *   post's handle, the family's ticker; `coinsN` / `buyers5m`: the card's coins that carry that story, copies included).
 *   A card of one story has neither (its keys are [key]).
 *
 * `tagOf(row)`: the coin's narrative `{ id, title, theme }` or null; null (the default) for no tagging at all, and the
 * result is then exactly as described above plus `themes: []`. With it: a tagged row carries `narrative: { id, title,
 * theme }` wherever it is listed. `subjectOf(narrative)` (lib/subjects.mjs; null for none): `{ key, title, quiet }` or
 * null; the coins of two or more narratives of one story subject (not quiet) then carry the subject's label instead of
 * their narrative's, and a card led by it is `{ kind: "narrative", key: "t:...", narrative: { id (the leading angle's),
 * title (the subject's), theme, newCoins1h (summed) }, subject: { key, title, angles: [{ id, title, buyers5m, coinsN }]
 * }, ... }` (`angles`: over the card's coins that carry the subject).
 * `cards` may hold `{ kind: "narrative", key: "n:<id>", narrative: { id, title, theme, newCoins1h, kind?, about? }, post, family,
 * buyers5m, coinsN, newN, olderN, coins }` (a card led by a narrative; each coin row has `isNew`; `newN` / `olderN`
 * count every coin, copies included, an unknown creation time as older; `post`: the post of its runner (largest market cap, then most bought) that
 * links one that may be shown and has words, else null; `family`: the waking family on the card, else null;
 * `newCoins1hOf(id)` gives `newCoins1h`); a post or family card has `narrative`: the one all its coins share, else
 * null. `themes`: `[{ theme, cards }]` of the narrative cards listed, most cards first.
 *
 * Every card coin row has `why: { how: "post" | "family" | "narrative" | "subject" | "entity" | "parody" | "burst" | "twin" |
 * "child" | "name" | "held", ref }` (head of the file, 4b). The result has `stats: { byName, released, noWhy, bridges?, links? }`
 * (counters, not part of the body; `bridges: { cut, held }` when 3b cut any weaker link or let go any prior-card hold;
 * `links: { entity, child, umbrella, cut }` with `links`).
 *
 * `links` (null: none; lib/story-links.mjs): `{ refsOf(row) → [{ id, name, kind, how }], specific(id) → bool,
 * startedOf(mint) → unix s | null }`. A card led by a named thing is `{ kind: "narrative", key: "e:<id>", narrative: {
 * id (its most-bought tagged coin's narrative, else 0), title (the thing's name), theme, newCoins1h: 0 }, entity: { id,
 * name, kind }, ... }` (the subject precedent); one led by a child label (nothing else holds it) is a family card under
 * "c:<parent mint>". By name (2d) skips a coin with stored refs.
 *
 * `bursts` (null: none; lib/burst-links.mjs): `{ open: [{ stem, since }] (the bursts open now), windowS, stemsOf(row) →
 * [{ stem, how, word }], wordsOf(row) → [word], textStemsOf(row) → [stem] (its description), creatorOf(row), known(word) }`;
 * the post a coin links (when it may be shown) is read for stems here. A card led by a burst is `{ kind: "narrative",
 * key: "b:<stem>", narrative: { id (its most-bought tagged carrier's narrative, else 0), title (the word as its
 * carriers wrote it, `word`), theme, newCoins1h: 0 }, burst: { stem, word, coinsN, named, deployers, spanS, since, windowS },
 * ... }` (`stem` the key, `word` lib/burst-links.mjs shownWord, for display; `named`: its coins that
 * carry the stem in the name, copies included; `deployers`: their distinct deployers; `spanS`: from the first to the last
 * of their launch times, null when fewer than two are known). The result's `stats.bursts`: `{ labels, textJoined, cut }`.
 *
 * `sameName` ("off" the default, "shadow", "on"; SAME_NAME, docs/SAME-NAME-SPEC.md): "on" adds the same-name labels
 * (head of the file, 2). A card led by one is `{ kind: "narrative", key: "w:<name>|<ticker>", narrative: { id (its
 * most-bought tagged coin's narrative, else 0), title (the name as its most-bought coin wrote it), theme, newCoins1h: 0 },
 * twin: { name, symbol, coinsN, deployers }, ... }` (the burst precedent; `deployers`: distinct `creatorOf(row)` of its
 * coins, else the burst look-up's), its coins' `why` "twin"; `stats.sameName`: `{ mode, groups, guardCut, nameOnly }`.
 * "shadow" returns exactly what "off" returns, plus `stats.sameName` (groupStoriesGen, sameNameShadow).
 *
 * `sticky` (head of the file, 6; null: none): `{ holdOf(mint) → { key (prior card), how, ref, nid, postId, parent,
 * nids? } | null, cardOf(key) → { at (first placed), head, postId } | null }` (lib/story-memory.mjs view). With it the
 * result also has `placed` (mint → { key (its card's), how, ref, nid, postId, parent, nids? }: every card's coins with a
 * firm reason, copies included, guests never; a held coin keeps the reason it was remembered for), `kept` (card key →
 * { head, postId }) and `liveKeys` (the keys of the labels that carry a coin now), for the caller's memory; they are
 * not part of the body.
 *
 * Runs in one go; groupStoriesGen is the same work in steps.
 */
export function groupStories(opts = {}) {
  return drain(groupStoriesGen(opts));
}

/** Longest stretch (ms) groupStoriesGen runs before it yields, checked between items (one item is never split). */
export const GROUP_STEP_MS = 4;
/**
 * STORY_HEAD_FRESH (`headFresh`): a post this old (s, from its id) or older heads a grouped card only when no coin of the
 * card links a younger one that may lead (the old-post rule of lib/coinrows.mjs OLD_POST_S and the event layers).
 */
export const HEAD_OLD_S = 86_400;
/**
 * STORY_POST_UNREAD (`unreadPosts`): coins that link the same X post nothing is stored of yet (`unreadPostOf`: never
 * fetched, so not gone) are one story once this many of them (copies folded) are on the page: "on" labels
 * them as that post's story (its key, so the card keeps it once the text is read); "shadow" only counts what would be
 * (`stats.unread`).
 */
export const UNREAD_POST_MIN = 2;
/**
 * STANDING_AFFAIRS (`affairs`: off | shadow | on): a curated subject label (`subjectOf`) of a standing figure
 * (`standingOf(subject)`: lib/subject-join.mjs standingKey, e.g. Jensen Huang, the White House) glues only the narratives of
 * its newest affair: narratives made (`narrCreatedOf(id)`, unix s) within AFFAIR_GAP_S of the next one in a chain from the
 * newest. The older affairs' narratives are their own stories again (n: cards). A narrative with no creation time stays out
 * of the affair. "shadow" counts the narratives and coins that would leave (`stats.affairs`); "on" applies it.
 */
export const AFFAIR_GAP_S = 6 * 3_600;
/**
 * BURST_DATED (`burstDated`: off | shadow | on): a coin with no launch time (`createdAt` null: its first stored trade is
 * only an upper bound, and trades are trimmed after a day) may join a burst by its name, but does not count toward the 2
 * coins and 2 deployers that make the burst, nor its deployers and span on the card. "shadow" counts the bursts that
 * would not be made (`stats.bursts.undatedWould`).
 */
export const BURST_DATED_MODES = Object.freeze(["off", "shadow", "on"]);
/** The newest affair of narratives `nids` (`createdOf(id)` → unix s or null): `{ keep: Set, left: [ids] }` (AFFAIR_GAP_S). */
export function newestAffair(nids, createdOf) {
  const dated = [], left = [];
  for (const id of nids) { let c = null; try { c = createdOf(id); } catch { c = null; } if (Number.isFinite(c)) dated.push([id, c]); else left.push(id); }
  dated.sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  // a chain from the newest: the first gap longer than AFFAIR_GAP_S ends the affair, every older narrative leaves
  const keep = new Set();
  let prev = null, cut = false;
  for (const [id, c] of dated) {
    if (!cut && prev != null && prev - c > AFFAIR_GAP_S) cut = true;
    if (cut) left.push(id); else { keep.add(id); prev = c; }
  }
  return { keep, left };
}

/**
 * groupStories as a generator for lib/sliced.mjs runSliced: it yields a label ("group:<phase>") at least every
 * GROUP_STEP_MS between items, and returns exactly what groupStories returns (groupStories drains it). The memory
 * (`sticky`) is read for every row in the first step, so a build that records into the same memory while this one is
 * paused changes nothing here. With `sameName` "shadow" it groups twice in the same steps (twice the work).
 */
export function* groupStoriesGen(opts = {}) {
  if (opts?.sameName !== "shadow") return yield* groupOnce(opts ?? {});
  // SAME_NAME=shadow: the page's grouping as without the switch, then the same rows grouped again with the same-name
  // labels on (the same memory as of now, nothing recorded from it), and only the difference counted
  // (`stats.sameName`: sameNameShadow). The returned grouping is exactly the one without the switch.
  const sticky = opts.sticky ? frozenSticky(opts.sticky, opts.rows ?? []) : null;
  const g = yield* groupOnce({ ...opts, sticky, sameName: "off" });
  let on = null;
  try { on = yield* groupOnce({ ...opts, sticky, sameName: "on" }); } catch { on = null; }
  g.stats.sameName = sameNameShadow(g, on);
  return g;
}

/**
 * SAME_NAME=shadow: what the grouping `on` (with the same-name labels) changes against the page's grouping `off`:
 * `{ mode: "shadow", groups (same-name labels made), coinsWouldMove, cardsWouldMerge (lib/story-links.mjs diffGroupings
 * moved and merges), guardCut (labels the chaining guard cut), nameOnly (names shared by coins of 2+ tickers: not
 * joined, counted), last: up to 10 { key, from: [card keys, "loose"], to, coins: [mint] } }` (`last`: the same-name
 * labels left whose coins sit elsewhere on the page now). `on` null (it failed): every count null, `error: true`.
 */
function sameNameShadow(off, on) {
  const sn = on?.stats?.sameName;
  if (!sn) return { mode: "shadow", groups: null, coinsWouldMove: null, cardsWouldMerge: null, guardCut: null, nameOnly: null, last: [], error: true };
  const d = diffGroupings(off, on);
  const where = (g) => {
    const m = new Map();
    for (const c of g.cards) for (const r of c.coins ?? []) { m.set(r.mint, c.key); for (const x of r.copies ?? []) m.set(x.mint, c.key); }
    return m;
  };
  const A = where(off), B = where(on), last = [];
  for (const t of sn.twins ?? []) {
    if (last.length >= 10) break;
    const from = [...new Set(t.mints.map((m) => A.get(m) ?? "loose"))], to = B.get(t.mints[0]) ?? "loose";
    if (from.length === 1 && from[0] === to) continue;
    last.push({ key: t.key, from, to, coins: t.mints });
  }
  return { mode: "shadow", groups: sn.groups, coinsWouldMove: d.moved, cardsWouldMerge: d.merges, guardCut: sn.guardCut, nameOnly: sn.nameOnly, last };
}

function* groupOnce({ rows = [], postIdOf = () => null, postOf = () => null, wakes = new Map(), nowMs = Date.now(), tagOf = null, newCoins1hOf = () => 0, subjectOf = null, keepAll = false, answeredOf = () => false, sticky = null, links = null, bursts = null, updatePostOf = null, subjectUpdates = false, wideOf = () => false, headFresh = false, unreadPostOf = null, unreadPosts = "off", affairs = "off", narrCreatedOf = null, standingOf = null, burstDated = "off", sameName = "off", creatorOf = null, noGuests = false } = {}) {
  // SAME_NAME: the same-name labels only when "on" (shadow runs this twice: groupStoriesGen)
  const twinOn = sameName === "on";
  // a wide parent (lib/wakeups.mjs wideParent: many children, or many launched in a day): its family and its children glue nothing
  const wideMemo = new Map();
  const wide = (m) => { if (typeof m !== "string") return false; if (!wideMemo.has(m)) { let v = false; try { v = !!wideOf(m); } catch { v = false; } wideMemo.set(m, v); } return wideMemo.get(m); };
  let t0 = performance.now();
  const due = () => performance.now() - t0 >= GROUP_STEP_MS;
  const posts = new Map(); // post id → { handle, text } | null, asked once
  const post = (id) => {
    if (id == null) return null;
    if (posts.has(id)) return posts.get(id);
    let p = null;
    try { const v = postOf(id); p = v && typeof v.handle === "string" && v.handle && typeof v.text === "string" ? { handle: v.handle, text: v.text, ...(v.quotes === true ? { quotes: true } : null) } : null; } catch { p = null; }
    posts.set(id, p);
    return p;
  };
  const dust = []; // every dust row: the ones a card takes as copies leave it (5b), the first DUST_MAX of the rest are sent
  // Narrative tags, asked once per row; a tagged row is listed as a copy that carries its narrative. A tag marked
  // `unsure` (lib/narrtags.mjs NARRATIVE_QUORUM: its two cheap reads disagreed, or the second is not in yet) links
  // nothing: no narrative or subject label, no by-name target, no sticky hold by narrative, and the row does not carry
  // it. The coin counts as read (it is not placed by name), and every other link (post, family, named thing, burst)
  // still applies to it. (The tagger's own tagOf never returns such a tag; this keeps any caller that passes one safe.)
  const tags = new Map(), unsure = new Set(); // mint → { id, title, theme, kind?, about? }; mints whose tag is unsure
  if (tagOf) for (const row of rows) {
    if (due()) { yield "group:tags"; t0 = performance.now(); }
    let t = null;
    try { t = tagOf(row) ?? null; } catch { t = null; }
    if (t && t.unsure === true) { unsure.add(row.mint); continue; }
    // `kind` / `about` (NARRATIVE_KIND) ride along once the narrative has a kind; without one the tag is as before
    if (t && Number.isInteger(t.id) && typeof t.title === "string" && typeof t.theme === "string") tags.set(row.mint, { id: t.id, title: t.title, theme: t.theme, ...(typeof t.kind === "string" && t.kind ? { kind: t.kind, about: typeof t.about === "string" && t.about ? t.about : null } : null) });
  }
  const tagged = (row) => { const t = tags.get(row.mint); return t ? { ...row, narrative: t } : row; };
  // 1. The dust floor; `live` are the other rows, in rank order.
  const live = [];
  for (const row of rows) {
    if (due()) { yield "group:dust"; t0 = performance.now(); }
    const why = dustWhy(row);
    if (why) { dust.push({ ...tagged(row), reason: why }); continue; }
    live.push(row);
  }
  // Which subjects hold two or more narratives (not quiet), and which narratives outside them hold two or more coins
  // (copies folded count once): only those are labels.
  const subj = new Map(), subjOfN = new Map(); // subject key → { s, nids }; narrative id → subject key (kept)
  const affairStats = { mode: affairs, subjects: 0, narratives: 0, coins: 0 }; // STANDING_AFFAIRS: what leaves (or would)
  // STANDING_AFFAIRS=on: subject key → the narratives its affair cut sent out this build. A remembered hold or head of that
  // subject never takes them back (stands, carries)
  const affairCut = new Map();
  const cutOut = (key, id) => affairCut.get(key)?.has(id) === true;
  if (subjectOf && tags.size) {
    const asked = new Map();
    for (const row of live) {
      if (due()) { yield "group:subjects"; t0 = performance.now(); }
      const t = tags.get(row.mint);
      if (!t) continue;
      if (!asked.has(t.id)) { let s = null; try { s = subjectOf(t) ?? null; } catch { s = null; } asked.set(t.id, s && !s.quiet && typeof s.key === "string" && typeof s.title === "string" ? s : null); }
      const s = asked.get(t.id);
      if (!s) continue;
      let b = subj.get(s.key);
      if (!b) subj.set(s.key, b = { s, nids: new Set() });
      b.nids.add(t.id);
    }
    // STANDING_AFFAIRS: a standing figure's subject glues its newest affair only
    if ((affairs === "on" || affairs === "shadow") && typeof narrCreatedOf === "function" && typeof standingOf === "function") {
      for (const [, b] of subj) {
        if (b.nids.size < 2) continue;
        let st = false;
        try { st = !!standingOf(b.s); } catch { st = false; }
        if (!st) continue;
        const { keep, left } = newestAffair([...b.nids], narrCreatedOf);
        if (!left.length) continue;
        affairStats.subjects++; affairStats.narratives += left.length;
        const gone = new Set(left);
        for (const row of live) { const t = tags.get(row.mint); if (t && gone.has(t.id)) affairStats.coins++; }
        if (affairs === "on") { b.nids = keep; affairCut.set(b.s.key, gone); }
      }
    }
    for (const [k, b] of subj) if (b.nids.size < 2) subj.delete(k); else for (const id of b.nids) subjOfN.set(id, k);
  }
  const nrows = new Map(); // narrative id → its rows
  for (const row of live) {
    const t = tags.get(row.mint);
    if (!t || subjOfN.has(t.id)) continue;
    let b = nrows.get(t.id);
    if (!b) nrows.set(t.id, b = []);
    b.push(row);
  }
  for (const [id, b] of nrows) if (foldCopies(b).length < 2) nrows.delete(id);
  // 2. The labels of each coin (by index in `live`). A label: { kind, key, id, idx: Set of indices, n (a narrative's
  // tag), s (a subject) }.
  const labels = new Map(), lab = live.map(() => new Set()), byName = new Map(); // index → the narrative it was placed by name under
  const label = (i, kind, id, extra) => {
    const key = kind === "subject" ? id : storyKey(kind, id);
    let L = labels.get(key);
    if (!L) labels.set(key, L = { kind, key, id, idx: new Set(), ...extra });
    L.idx.add(i); lab[i].add(key);
  };
  const unlabel = (L, i) => { L.idx.delete(i); lab[i].delete(L.key); };
  // A waking family's label: the parent's mint (as the 5-minute series files it: coinStoryKey). The family's chosen post
  // is not given to its coins: a post labels only the coins that link it themselves. `famOf`: index → the waking
  // family's mint (the card's `family`). A wide parent's family labels nothing.
  const famLabel = (i, w) => { famOf.set(i, w.mint); label(i, "family", w.mint); };
  const famOf = new Map(), kids = new Set(); // the waking families with a coin of theirs on the page
  const ownPost = live.map(() => null); // index → the post it links itself, when that post may be shown (its `why`)
  // STORY_POST_UNREAD: post id → the indices that link it while nothing of it is stored (UNREAD_POST_MIN)
  const unreadAt = new Map(), unreadOk = new Set(); // unreadOk: the unread posts labelled as stories ("on")
  const unreadMemo = new Map();
  const unreadQ = (id) => {
    if (unreadPosts !== "on" && unreadPosts !== "shadow") return false;
    const k = String(id);
    if (!unreadMemo.has(k)) { let v = false; try { v = !!unreadPostOf?.(id); } catch { v = false; } unreadMemo.set(k, v); }
    return unreadMemo.get(k);
  };
  // SAME_NAME=on: index → its same-name key (twinKey) or null; key → its coins (copyKey, copies count once); name part of
  // a key → the keys (tickers) it has on the page (nameOnly)
  const twinAt = twinOn ? live.map(() => null) : null, twinCoins = new Map(), twinNames = new Map();
  // whether a same-name key has another coin on the page now (2+ coins, copies folded): a twin hold or head stands
  const twinLive = (k) => twinOn && typeof k === "string" && (twinCoins.get(k)?.size ?? 0) >= 2;
  for (let i = 0; i < live.length; i++) {
    if (due()) { yield "group:labels"; t0 = performance.now(); }
    const row = live[i];
    const own = postIdOf(row) ?? null;
    if (own != null && post(own)) { label(i, "post", own); ownPost[i] = own; }
    else if (own != null && unreadQ(own)) { let a = unreadAt.get(String(own)); if (!a) unreadAt.set(String(own), a = { id: own, idx: [] }); a.idx.push(i); }
    const wake = row.parent?.mint && !wide(row.parent.mint) ? wakes.get(row.parent.mint) ?? null : null;
    if (wake) { famLabel(i, wake); kids.add(wake.mint); }
    const t = tags.get(row.mint);
    if (t && subjOfN.has(t.id)) label(i, "subject", subjOfN.get(t.id), { s: subj.get(subjOfN.get(t.id)).s, nids: subj.get(subjOfN.get(t.id)).nids });
    else if (t && nrows.has(t.id)) label(i, "narrative", t.id, { n: t });
    // SAME_NAME=on: each coin's same-name key, and the coins (copies folded) of each key and of each name
    if (twinOn) {
      const k = twinKey(row);
      twinAt[i] = k;
      if (k != null) {
        let s = twinCoins.get(k);
        if (!s) twinCoins.set(k, s = new Set());
        s.add(copyKey(row) ?? `\0${row.mint}`);
        const nk = k.slice(0, k.lastIndexOf("|"));
        let ts = twinNames.get(nk);
        if (!ts) twinNames.set(nk, ts = new Set());
        ts.add(k);
      }
    }
  }
  // STORY_POST_UNREAD: the unread posts UNREAD_POST_MIN+ coins link (copies folded) are those coins' story; `unread`
  // counts them, their coins, and the coins no other label holds (that would leave the loose list)
  let unread = null;
  if (unreadAt.size) {
    unread = { mode: unreadPosts, posts: 0, coins: 0, loose: 0 };
    for (const a of unreadAt.values()) {
      if (foldCopies(a.idx.map((i) => live[i])).length < UNREAD_POST_MIN) continue;
      unread.posts++; unread.coins += a.idx.length;
      for (const i of a.idx) if (!lab[i].size) unread.loose++; // no post, family, narrative or subject label (named things and bursts come later)
      if (unreadPosts !== "on") continue;
      unreadOk.add(String(a.id));
      for (const i of a.idx) { label(i, "post", a.id); ownPost[i] = a.id; }
    }
    if (!unread.posts) unread = null;
  }
  // The waking family's parent coin itself takes its family's label, when a coin of that family is on the page (alone it
  // would join nothing).
  for (let i = 0; i < live.length; i++) { const self = wide(live[i].mint) ? null : wakes.get(live[i].mint) ?? null; if (self && kids.has(self.mint) && !famOf.has(i)) famLabel(i, self); }
  // Whether the tagger has read a coin (a tag, or answered "none"); an error counts as read.
  const answeredRow = (row) => { try { return tags.has(row.mint) || unsure.has(row.mint) || !!answeredOf(row); } catch { return true; } };
  // Story links (lib/story-links.mjs): each coin's stored named things, asked once per row.
  const refsMemo = new Map();
  const refsOfRow = (row) => {
    if (!links?.refsOf) return [];
    let r = refsMemo.get(row.mint);
    if (r === undefined) { try { r = links.refsOf(row) ?? []; } catch { r = []; } if (!Array.isArray(r)) r = []; refsMemo.set(row.mint, r); }
    return r;
  };
  // Burst links (lib/burst-links.mjs, `bursts`): each row's stems, asked once per row; the post it links is read for stems
  // only when that post may be shown.
  const bOpen = Array.isArray(bursts?.open) ? bursts.open.filter((b) => typeof b?.stem === "string") : [];
  const bWindow = Number.isFinite(bursts?.windowS) ? bursts.windowS : BURST_LINK_DEFAULTS.windowS;
  const bMemo = new Map(); // mint → { stems, words, text, creator }
  const bOf = (row) => {
    let m = bMemo.get(row.mint);
    if (m) return m;
    const ask = (f, d) => { try { const v = f?.(row); return v ?? d; } catch { return d; } };
    const own = postIdOf(row) ?? null, p = own != null ? post(own) : null;
    const text = new Set(ask(bursts.textStemsOf, []));
    if (p) for (const s of textStems(p.text)) text.add(s);
    m = { stems: ask(bursts.stemsOf, []), words: ask(bursts.wordsOf, []), text: [...text], creator: ask(bursts.creatorOf, null) };
    bMemo.set(row.mint, m);
    return m;
  };
  const knownWord = (w) => { try { return !!bursts?.known?.(w); } catch { return false; } };
  // a coin's deployer (a same-name card's `twin.deployers`): `creatorOf(row)`, else the burst look-up's, else none
  const creatorAt = (row) => { let c = null; try { c = creatorOf ? creatorOf(row) : bursts ? bOf(row).creator : null; } catch { c = null; } return typeof c === "string" && c ? c : null; };
  // the open stems a row carries now, by name or by text (sticky: a burst coin is held while this holds its stem)
  const carriedOf = (row) => {
    const out = new Set();
    if (!bOpen.length) return out;
    const m = bOf(row);
    for (const b of bOpen) {
      if (m.stems.some((x) => x?.stem === b.stem) || m.text.includes(b.stem) || m.words.some((w) => affixCarrier(w, b.stem, knownWord))) out.add(b.stem);
    }
    return out;
  };
  // Whether the reason a coin was remembered for still stands (head of the file, 6): the post it links (still linked and
  // may be shown), its family (the same parent), its narrative or subject (its tag is still that narrative, or one of the
  // subject's; an unread coin, or no tagging at all, keeps it; a tag read to another narrative or to none does not).
  const stands = (h, row) => {
    switch (h?.how) {
      case "post": { const own = postIdOf(row) ?? null; return own != null && h.postId != null && String(own) === String(h.postId) && (!!post(own) || unreadOk.has(String(own))); }
      // a family coin held in a post's card (the family sided with its chosen post): only while a coin of the same family
      // on the page still links that post itself (famPosts), so a remembered placement never glues the family to a post alone
      case "family": case "child": {
        if (h.parent == null || wide(h.parent) || !(row.parent?.mint === h.parent || row.mint === h.parent)) return false;
        const pk = typeof h.key === "string" ? parseStoryKey(h.key) : null;
        return h.how !== "family" || pk?.kind !== "post" || !!famPosts.get(h.parent)?.has(String(pk.id));
      }
      // a named thing: the coin still carries it (its refs read again may not)
      case "entity": case "parody": return Number.isInteger(h.eid) && refsOfRow(row).some((r) => r?.id === h.eid);
      // a burst: still open, and the coin still carries its stem (name or text)
      case "burst": return typeof h.ref === "string" && carriedOf(row).has(h.ref);
      // the same name (SAME_NAME=on): the coin still has the key, and another coin with it is on the page
      case "twin": return typeof h.ref === "string" && twinLive(`w:${h.ref}`) && twinKey(row) === `w:${h.ref}`;
      case "narrative": case "subject": {
        const t = tags.get(row.mint);
        // STANDING_AFFAIRS=on: a subject hold of a narrative the affair cut sent out does not stand (it is its own story now)
        if (h.how === "subject" && typeof h.key === "string" && affairCut.has(h.key) && (t ? cutOut(h.key, t.id) : cutOut(h.key, h.nid))) return false;
        if (t) return t.id === h.nid || (h.how === "subject" && Array.isArray(h.nids) && h.nids.includes(t.id));
        return !tagOf || !answeredRow(row);
      }
      default: return false;
    }
  };
  // Sticky groups (head of the file, 6): each coin's prior card key, when that card is still remembered and the reason the
  // coin was placed there still stands. `stk[i]`: the key or null; `hold[i]`: what the memory has of the coin;
  // `held`: prior key → the indices it holds together (a link of its own, never cut, apart from `labels`).
  const stk = live.map(() => null), hold = live.map(() => null), held = new Map(), priorOf = new Map(); // priorOf: prior key → its card's memory
  let released = 0;
  // the memory as of now, for every row (holdOf / cardOf read once each, in this step): another build may record into
  // it while this one is paused
  if (sticky) sticky = frozenSticky(sticky, live);
  // parent mint → the posts its family's coins on the page link themselves (the parent coin's own included)
  const famPosts = new Map();
  for (let i = 0; i < live.length; i++) {
    if (ownPost[i] == null) continue;
    for (const pm of [live[i].parent?.mint, live[i].mint]) { if (typeof pm !== "string") continue; let s = famPosts.get(pm); if (!s) famPosts.set(pm, s = new Set()); s.add(String(ownPost[i])); }
  }
  yield "group:memory"; t0 = performance.now();
  if (sticky) for (let i = 0; i < live.length; i++) {
    if (due()) { yield "group:sticky"; t0 = performance.now(); }
    const row = live[i];
    let h = null, c = null;
    try { h = sticky.holdOf(row.mint) ?? null; c = typeof h?.key === "string" ? sticky.cardOf(h.key) ?? null : null; } catch { h = null; c = null; }
    if (!h) continue;
    if (!headOk(c?.head)) continue;
    // a post that may not be shown any more (gone) holds nothing; nor does a reason that no longer stands
    let ok = false;
    try { ok = stands(h, row); } catch { ok = false; }
    if ((c.head.kind === "post" && !post(c.head.id) && !unreadOk.has(String(c.head.id))) || !ok) { released++; continue; }
    const k = h.key;
    stk[i] = k; hold[i] = h; priorOf.set(k, c);
    let set = held.get(k);
    if (!set) held.set(k, set = new Set());
    set.add(i);
  }
  yield "group:held"; t0 = performance.now();
  const ck = live.map((r) => copyKey(r) ?? `\0${r.mint}`); // copies are one coin
  const distinct = (idx) => { const s = new Set(); for (const i of idx) s.add(ck[i]); return s.size; };
  // BURST_DATED: a burst label the cuts left with fewer than 2 dated coins (copies folded) of 2 deployers among its name
  // carriers is no burst any more (on: dropped; shadow: counted once a label)
  const datedSeen = new Set();
  const datedPrune = (Ls) => {
    if (!dated || !burstStats) return;
    for (const L of Ls) {
      if (L.kind !== "burst" || !L.idx.size || datedSeen.has(L.key)) continue;
      const hw = bHows.get(L.key), ks = new Set(), cs = new Set();
      for (const i of L.idx) { if (!dated(i) || (hw && hw.get(i) !== "name")) continue; ks.add(ck[i]); const c = bOf(live[i]).creator; if (c) cs.add(c); }
      if (ks.size >= 2 && cs.size >= 2) continue;
      datedSeen.add(L.key);
      if (burstDated === "on") { for (const i of [...L.idx]) unlabel(L, i); burstStats.undatedHeld = (burstStats.undatedHeld ?? 0) + 1; }
      else burstStats.undatedWould = (burstStats.undatedWould ?? 0) + 1;
    }
  };
  // Story links (lib/story-links.mjs, `links`): a specific named thing two or more coins carry ("e:<id>"), and a parent
  // coin in a story with its children launched since that story began ("c:<parent mint>"). Both are guarded below like
  // a narrative. A child's story start: the persisted story's (links.startedOf), else when its card was first placed
  // (the story memory).
  const linkStats = links ? { entity: 0, child: 0, umbrella: 0, cut: 0 } : null;
  const hows = new Map(); // entity label key → Map<index, "ref" | "parody">
  const childParent = new Set(); // indices that carry a child label as the parent
  if (links) {
    const startedOf = (mint) => {
      let s = null;
      try { s = links.startedOf?.(mint) ?? null; } catch { s = null; }
      if (Number.isFinite(s)) return s;
      if (!sticky) return null;
      try { const h = sticky.holdOf(mint); const c = typeof h?.key === "string" ? sticky.cardOf(h.key) : null; return Number.isFinite(c?.at) ? c.at : null; } catch { return null; }
    };
    let specific = () => false;
    if (typeof links.specific === "function") { const memo = new Map(); specific = (id) => { if (!memo.has(id)) { let v = false; try { v = !!links.specific(id); } catch { v = false; } memo.set(id, v); } return memo.get(id); }; }
    const ll = linkLabels({ live, refsOf: refsOfRow, specific, startedOf, inStory: (i) => lab[i].size > 0 || stk[i] != null, copyKeyOf: (i) => ck[i] });
    for (const b of ll.entity) { for (const i of b.idx.keys()) label(i, "entity", b.e.id, { e: b.e }); hows.set(storyKey("entity", b.e.id), b.idx); }
    let childN = 0;
    for (const k of ll.child) { if (wide(k.parent?.mint)) continue; childN++; label(k.pi, "child", k.parent.mint, { p: k.parent }); childParent.add(k.pi); for (const i of k.idx) label(i, "child", k.parent.mint, { p: k.parent }); }
    Object.assign(linkStats, ll.stats, { child: childN });
    yield "group:links"; t0 = performance.now();
  }
  // Burst links (lib/burst-links.mjs, `bursts`): a stem bursting now that 2+ coins (copies folded) of 2+ deployers carry in
  // the name; the coins whose text carries it join. Guarded below like a narrative.
  const burstStats = bursts ? { labels: 0, textJoined: 0, cut: 0 } : null;
  const bHows = new Map(); // burst label key → Map<index, "name" | "text">
  const tOf = (r) => (Number.isFinite(r.createdAt) ? r.createdAt : Number.isFinite(r.firstSeenAt) ? r.firstSeenAt : null);
  // BURST_DATED: a coin's launch time only when it is known (its first stored trade is not one)
  const dated = burstDated === "on" || burstDated === "shadow" ? (i) => Number.isFinite(live[i]?.createdAt) : null;
  if (bursts && bOpen.length) {
    const bl = burstLabels({ live, bursts: bOpen, windowS: bWindow, stemsOf: (i) => bOf(live[i]).stems, wordsOf: (i) => bOf(live[i]).words, textStemsOf: (i) => bOf(live[i]).text, creatorOf: (i) => bOf(live[i]).creator, timeOf: (i) => tOf(live[i]), known: knownWord, copyKeyOf: (i) => ck[i], ...(dated ? { datedOf: dated, datedMode: burstDated } : null) });
    for (const b of bl.labels) { for (const i of b.idx.keys()) label(i, "burst", b.stem, { b: { stem: b.stem, since: b.since, word: b.word ?? b.stem } }); bHows.set(storyKey("burst", b.stem), b.idx); if (b.undatedWould) datedSeen.add(storyKey("burst", b.stem)); }
    Object.assign(burstStats, bl.stats);
    yield "group:bursts"; t0 = performance.now();
  }
  // SAME_NAME=on: 2+ coins (copies folded) with one same-name key carry "w:<name>|<ticker>", whatever their parents; a
  // label carries the name and ticker as its most-bought coin wrote them (5-minute buyers, then the mint). Guarded below
  // like a narrative, and strong in 3b. `twinStats.nameOnly`: names on 2+ tickers (not joined, counted).
  const twinStats = twinOn ? { mode: "on", groups: 0, guardCut: 0, nameOnly: 0 } : null;
  if (twinOn) {
    const at = new Map(); // key → its indices
    for (let i = 0; i < live.length; i++) { const k = twinAt[i]; if (k != null && twinCoins.get(k).size >= 2) { let a = at.get(k); if (!a) at.set(k, a = []); a.push(i); } }
    for (const [k, idx] of at) {
      twinStats.groups++;
      const top = idx.reduce((b, i) => (b < 0 || (live[i].buyers5m ?? 0) > (live[b].buyers5m ?? 0) || ((live[i].buyers5m ?? 0) === (live[b].buyers5m ?? 0) && byMint(live[i].mint, live[b].mint) < 0) ? i : b), -1);
      const tw = { name: typeof live[top].name === "string" ? live[top].name : null, symbol: typeof live[top].symbol === "string" ? live[top].symbol : null };
      for (const i of idx) label(i, "twin", k.slice(2), { t: tw });
    }
    for (const ks of twinNames.values()) if (ks.size >= 2) twinStats.nameOnly++;
    yield "group:twins"; t0 = performance.now();
  }
  // The chaining guard (head of the file): for each narrative or subject label, the groups the OTHER labels make (all of
  // them, as labelled, before any cut: the result does not depend on the order of the labels); a group that holds
  // exactly one of its coins (copies folded) is a lone bridge, cut when both sides are stories of their own.
  // With sticky groups each prior card is a group of its own here, and a coin held in a prior card is a bridge candidate
  // on ANY label of another key (a post's, a family's too) that would carry it towards another story; it is never cut
  // from a label of its own prior card's key (its prior card holds it there anyway).
  const cuttable = (L, i) => (GUARDED.has(L.kind) ? stk[i] !== L.key : stk[i] != null && stk[i] !== L.key);
  const cuts = [];
  // The groups the other labels make, for every label at once (one walk, not one union-find per label): the coins, the
  // labels and the prior cards as one graph (a coin is linked to each label and prior card that holds it; a prior card to
  // the live label of its key, as the cards are joined in step 3), so the groups without L are the pieces the graph
  // falls into when L's node is taken out (lib/stories.mjs cutGraph).
  // SAME_NAME: a same-name label is no glue when any OTHER label is guarded: the other labels are read against a second
  // graph without the same-name labels (G2), so one twin pair never makes a narrative's (a post's, ...) coin a lone
  // bridge. A same-name label itself is read against every other label, same-name ones included (G): two pairs between
  // the same two stories hold each other. Without same-name labels there is no G2 and every label reads G, as before.
  const LS = [...labels.values()], heldList = [...held];
  const graphOf = (ls) => cutGraph(live.length, ls, heldList.map(([k, h]) => ({ idx: h, label: labels.has(k) ? ls.indexOf(labels.get(k)) : -1 })));
  const G = graphOf(LS);
  const LS2 = LS.some((L) => L.kind === "twin") ? LS.filter((L) => L.kind !== "twin") : null, G2 = LS2 ? graphOf(LS2) : null;
  const at2 = LS2 ? new Map(LS2.map((L, j) => [L, j])) : null;
  yield "group:graph"; t0 = performance.now();
  for (let li = 0; li < LS.length; li++) {
    if (due()) { yield "group:guard"; t0 = performance.now(); }
    const L = LS[li];
    if (!GUARDED.has(L.kind) && ![...L.idx].some((i) => cuttable(L, i))) continue;
    const [g, gi] = G2 && L.kind !== "twin" ? [G2, at2.get(L)] : [G, li];
    // a coin of L is in another group when another label or a prior card holds it (else it is free: L's alone)
    const pieceOf = g.around(gi);
    const per = new Map(), free = []; // group (piece) → L's indices in it; L's coins of no other label
    for (const i of L.idx) {
      if (g.deg[i] < 2) { free.push(i); continue; }
      const r = pieceOf(i);
      let a = per.get(r);
      if (!a) per.set(r, a = []);
      a.push(i);
    }
    if (per.size + (free.length ? 1 : 0) < 2) continue; // L joins nothing that is joined already
    // A child label is anchored at its parent: the children belong on the parent's side (its home group), so the parent
    // is never cut from its own label and children of no other label never count as a story of their own against it;
    // only a child that sits in ANOTHER story of 2+ coins is a bridge candidate (cut from the label, it stays there).
    let home = null;
    if (L.kind === "child") { for (const i of L.idx) if (live[i].mint === L.id) { home = g.deg[i] >= 2 ? pieceOf(i) : "free"; break; } }
    // only a lone coin (copies folded) that may be cut asks for the groups' members
    let any = false;
    for (const [r, mine] of per) if (!(home != null && r === home) && distinct(mine) === 1 && mine.some((i) => cuttable(L, i))) { any = true; break; }
    if (!any) continue;
    const members = g.members(gi, per); // group (of the groups L touches) → all its indices
    for (const [r, mine] of per) {
      if (home != null && r === home) continue;
      if (distinct(mine) !== 1) continue;
      const own = members.get(r).filter((j) => !L.idx.has(j)), rest = [...free];
      for (const [r2, m] of members) if (r2 !== r) rest.push(...m);
      if (distinct(own) >= 2 && distinct(rest) >= 2) for (const i of mine) if (cuttable(L, i)) cuts.push([L, i]);
    }
  }
  yield "group:guard"; t0 = performance.now();
  const twinCut = new Set(); // SAME_NAME: the same-name labels the guard cut (a pair cut on both sides counts once)
  for (const [L, i] of cuts) { if (linkStats && (L.kind === "entity" || L.kind === "child") && L.idx.has(i)) linkStats.cut++; if (burstStats && L.kind === "burst" && L.idx.has(i)) burstStats.cut++; if (twinStats && L.kind === "twin") twinCut.add(L.key); unlabel(L, i); }
  if (twinStats) twinStats.guardCut = twinCut.size;
  for (const L of labels.values()) if (GUARDED.has(L.kind) && distinct(L.idx) < 2) for (const i of [...L.idx]) unlabel(L, i); // too few coins left to be a story
  datedPrune(labels.values());
  for (const [k, L] of labels) if (!L.idx.size) labels.delete(k);
  // 3b. Identities (head of the file): a weaker link never joins two stories that each have their own identity.
  const bridges = { cut: 0, held: 0 };
  {
    const n = live.length, up = Int32Array.from({ length: n }, (_, i) => i), idAt = new Int32Array(n).fill(-1);
    const find = (i) => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
    const join = (a, b) => { a = find(a); b = find(b); if (a === b) return; up[b] = a; if (idAt[a] < 0) idAt[a] = idAt[b]; };
    const idOf = (i) => idAt[find(i)];
    // the strong links: a post the coin links itself, a narrative or a subject, the same name and ticker; copies are one coin; a child (or a
    // waking family's coin) whose own post names its parent coin (its ticker or its name) is the parent's story
    for (const L of labels.values()) { let f = -1; for (const i of L.idx) if (strongIn(L, i, ownPost)) { if (f < 0) f = i; else join(f, i); } }
    const firstOf = new Map(), indexOf = new Map();
    for (let i = 0; i < n; i++) { indexOf.set(live[i].mint, i); const f = firstOf.get(ck[i]); if (f === undefined) firstOf.set(ck[i], i); else join(f, i); }
    // The rescue only folds a child whose story so far is its own post (with its copies, the parent's, or other children
    // of the parent): a child already joined by a strong link to other coins (a narrative or subject it shares) holds an
    // identity of its own, and naming the parent must not glue that story to the parent's.
    const comp = new Map(); // root (before any rescue) → its indices
    for (let i = 0; i < n; i++) { const r = find(i); let a = comp.get(r); if (!a) comp.set(r, a = []); a.push(i); }
    const ckOfMint = (m) => { const j = m ? indexOf.get(m) : undefined; return j === undefined ? null : ck[j]; };
    const rescue = [];
    for (let i = 0; i < n; i++) {
      const pm = live[i].parent?.mint, p = ownPost[i] != null && pm ? indexOf.get(pm) : undefined;
      if (p === undefined || ![...lab[i]].some((k) => lab[p].has(k))) continue;
      if (comp.get(find(i)).some((j) => ck[j] !== ck[i] && ck[j] !== ck[p] && ckOfMint(live[j].parent?.mint) !== ck[p])) continue;
      if (namesCoin(post(ownPost[i])?.text, live[p])) rescue.push([p, i]);
    }
    for (const [p, i] of rescue) join(p, i);
    // an identity: a post a coin links itself, or a narrative or subject label (two or more coins share it)
    for (let i = 0; i < n; i++) if (ownPost[i] != null || [...lab[i]].some((k) => { const K = labels.get(k).kind; return K === "narrative" || K === "subject"; })) { const r = find(i); if (idAt[r] < 0) idAt[r] = r; }
    // the weaker links, in order: prior cards (with their key's live label), then waking families, children, named
    // things, bursts; most coins first, then the key
    const items = [];
    for (const [k, set] of held) items.push({ o: -1, k, set, L: labels.get(k) ?? null });
    const ORD = { post: 0, family: 0, child: 1, entity: 2, burst: 3 };
    for (const L of labels.values()) if (Object.hasOwn(ORD, L.kind) && [...L.idx].some((i) => !strongIn(L, i, ownPost))) items.push({ o: ORD[L.kind], k: L.key, set: null, L, d: distinct(L.idx) });
    items.sort((x, y) => x.o - y.o || (x.o < 0 ? 0 : y.d - x.d) || byMint(x.k, y.k));
    const touched = new Set();
    for (const it of items) {
      if (due()) { yield "group:identity"; t0 = performance.now(); }
      const L = it.L, members = new Set([...(it.set ?? []), ...(L?.idx ?? [])]);
      const strong = L ? [...L.idx].filter((i) => strongIn(L, i, ownPost)) : [];
      const per = new Map(); // identity → its coins (copies folded) among the members
      for (const i of members) { const d = idOf(i); if (d >= 0) { let s = per.get(d); if (!s) per.set(d, s = new Set()); s.add(ck[i]); } }
      const out = new Set();
      if (per.size >= 2) {
        // the side the link belongs to: its own coins' identity (a post the coins link themselves), else the parent's
        // (a family, a child label), else, for a waking family, the identity of its chosen post when one of its coins
        // here links that post itself (the post never labels the family's other coins: only this side is picked), else
        // the identity that holds most of its coins (a tie: none)
        let home = strong.length ? idOf(strong[0]) : -1;
        if (home < 0 && L && (L.kind === "child" || L.kind === "family" || L.kind === "post")) {
          const pm = L.kind === "post" ? [...L.idx].map((i) => famOf.get(i)).find((m) => m != null) : L.id, p = pm != null ? indexOf.get(pm) : undefined;
          if (p !== undefined) home = idOf(p);
        }
        if (home < 0 && L?.kind === "family") {
          const fp = wakes.get(L.id)?.postId ?? null;
          const j = fp == null ? undefined : [...members].find((i) => ownPost[i] != null && String(ownPost[i]) === String(fp));
          if (j !== undefined) home = idOf(j);
        }
        if (home < 0) {
          // a burst: the identity with most coins named for the word (a coin whose text only carries it counts less)
          const hw = L?.kind === "burst" ? bHows.get(L.key) ?? null : null, named = new Map();
          if (hw) for (const i of members) { const d = idOf(i); if (d >= 0 && hw.get(i) === "name") { let s = named.get(d); if (!s) named.set(d, s = new Set()); s.add(ck[i]); } }
          const score = ([d, s]) => [named.get(d)?.size ?? 0, s.size];
          const top = [...per].map((e) => [e[0], score(e)]).sort((x, y) => y[1][0] - x[1][0] || y[1][1] - x[1][1]);
          if (top[0][1][0] > top[1][1][0] || (top[0][1][0] === top[1][1][0] && top[0][1][1] > top[1][1][1])) home = top[0][0];
        }
        for (const i of members) { const d = idOf(i); if (d >= 0 && d !== home) out.add(i); }
      }
      let f = -1;
      for (const i of members) if (!out.has(i)) { if (f < 0) f = i; else join(f, i); }
      for (const i of out) {
        if (it.set?.has(i)) { it.set.delete(i); stk[i] = null; hold[i] = null; bridges.held++; }
        if (L?.idx.has(i) && !strongIn(L, i, ownPost)) { unlabel(L, i); bridges.cut++; touched.add(L); }
      }
      if (it.set && !it.set.size) held.delete(it.k);
    }
    for (const L of touched) if (GUARDED.has(L.kind) && distinct(L.idx) < 2) for (const i of [...L.idx]) unlabel(L, i);
    datedPrune(touched);
    for (const [k, L] of labels) if (!L.idx.size) labels.delete(k);
  }
  yield "group:identity"; t0 = performance.now();
  // 2d. By name, with tagging: a coin of no label that the tagger has not read yet (a coin the trending gate just
  // promoted, say; a coin it answered "none" for stays loose) joins the card of the one narrative or subject whose title
  // names it (lib/narrtags.mjs titleFitsName, the tagger's own test; a subject is matched by its title and its
  // narratives' titles) as a guest: it does not carry the label (it counts in no part, no guard, no post choice) and is
  // never remembered (sticky), so it is asked afresh each build until its own tag decides. Two or more fits: no card.
  // The row carries `byName: true` and the narrative it fits (a subject's: the narrative whose title fits, else its
  // first coin's).
  const guest = new Map(); // index → the label key it joins by name
  // GUEST_WHEN_DOWN (`noGuests`, LOCAL_FAST=on: lib/narrtags.mjs guestsOff): the local model has not answered for 2
  // minutes, so unread coins are unread for that reason: none joins by name; each stays its own row (nothing hidden).
  // The joins left out are counted (`stats.guestsSkipped`, only then).
  let guestsSkipped = 0;
  if (tagOf && labels.size) {
    // titleFitsName(title, row), each title and each row prepared once (a side that fails fits nothing)
    const fitT = new Map();
    const titleFit = (title) => { if (!fitT.has(title)) { let v = null; try { v = fitTitle(title); } catch { v = null; } fitT.set(title, v); } return fitT.get(title); };
    const fits = (title, nm) => { if (typeof title !== "string" || !nm) return false; const T = titleFit(title); if (!T) return false; try { return fitsPrepared(T, nm); } catch { return false; } };
    const targets = [];
    for (const L of labels.values()) {
      if (L.kind === "narrative") targets.push({ L, titles: [[L.n.title, L.n]] });
      else if (L.kind === "subject") {
        const own = new Map();
        for (const i of L.idx) { const t = tags.get(live[i].mint); if (t && !own.has(t.id)) own.set(t.id, t); }
        const first = tags.get(live[Math.min(...L.idx)].mint);
        targets.push({ L, titles: [[L.s.title, first], ...[...own.values()].map((t) => [t.title, t])] });
      }
    }
    for (let i = 0; i < live.length; i++) {
      if (due()) { yield "group:guests"; t0 = performance.now(); }
      const row = live[i];
      if (lab[i].size || stk[i] != null || !targets.length) continue;
      if (answeredRow(row) || refsOfRow(row).length) continue; // read (a tag, "none", or named things stored): its own answer decides
      const hits = [];
      let nm = null;
      try { nm = fitName({ name: row.name, symbol: row.symbol }); } catch { nm = null; }
      for (const tg of targets) { const m = tg.titles.find(([title]) => fits(title, nm)); if (m) hits.push([tg, m[1]]); }
      if (hits.length !== 1) continue;
      if (noGuests) { guestsSkipped++; continue; }
      const [tg, n] = hits[0];
      guest.set(i, tg.L.key);
      byName.set(i, { id: n.id, title: n.title, theme: n.theme });
    }
  }
  // Each coin's `why`: what keeps it in its card, `{ how, key, ref }` (`ref`: the evidence as a reader knows it). From its
  // labels left after the guard, by KIND_RANK (a post it links itself before its family's post): "post" (the post's
  // handle), "family" (the family's ticker), "narrative" / "subject" (the title); else "name" for a guest (the title of
  // the story it joins), else "held" for a coin only its prior card holds (the reason it was remembered for).
  const why = live.map(() => null);
  const whyOf = (L, i) => {
    if (L.kind === "post") {
      if (ownPost[i] != null && storyKey("post", ownPost[i]) === L.key) return { how: "post", key: L.key, ref: post(L.id)?.handle ?? null };
      return { how: "family", key: L.key, ref: wakes.get(famOf.get(i))?.symbol ?? null };
    }
    if (L.kind === "family") return { how: "family", key: L.key, ref: wakes.get(L.id)?.symbol ?? null };
    if (L.kind === "entity") return { how: hows.get(L.key)?.get(i) === "parody" ? "parody" : "entity", key: L.key, ref: L.e.name, eid: L.e.id };
    // `ref` the stem (the memory checks the coin still carries it), `shown` the word as written for the row (the stem is only a key)
    if (L.kind === "burst") return { how: "burst", key: L.key, ref: L.b.stem, shown: L.b.word ?? L.b.stem };
    // the same name and ticker: `ref` the key's "<name>|<ticker>" (the memory's), `shown` the name as written
    if (L.kind === "twin") return { how: "twin", key: L.key, ref: L.id, shown: L.t?.name ?? null };
    // a child label's parent is the family's own coin; its children were launched during the story
    if (L.kind === "child") return childParent.has(i) && live[i].mint === L.id ? { how: "family", key: L.key, ref: L.p.symbol ?? null, self: true } : { how: "child", key: L.key, ref: L.p.symbol ?? null };
    return { how: L.kind, key: L.key, ref: L.kind === "narrative" ? L.n.title : L.s.title };
  };
  for (let i = 0; i < live.length; i++) {
    if (due()) { yield "group:why"; t0 = performance.now(); }
    if (lab[i].size) {
      const ws = [...lab[i]].map((k) => whyOf(labels.get(k), i));
      ws.sort((x, y) => KIND_RANK[labels.get(x.key).kind] - KIND_RANK[labels.get(y.key).kind] || (x.how === "post" ? 0 : 1) - (y.how === "post" ? 0 : 1) || byMint(x.key, y.key));
      why[i] = ws[0];
    } else if (guest.has(i)) why[i] = { how: "name", key: guest.get(i), ref: partTitle(labels.get(guest.get(i)), post, wakes) };
    else if (stk[i] != null) {
      // a coin held for a burst was remembered by the stem: the row shows its card's word for it, else no ref
      const h = hold[i], hb = priorOf.get(stk[i])?.head?.b;
      // (a coin held for its same name was remembered by the key: the row shows its own name)
      why[i] = h.how === "burst" ? { how: "held", key: stk[i], ref: h.ref ?? null, shown: hb && hb.stem === h.ref && typeof hb.word === "string" && hb.word ? hb.word : null }
        : h.how === "twin" ? { how: "held", key: stk[i], ref: h.ref ?? null, shown: typeof live[i].name === "string" ? live[i].name : null }
        : { how: "held", key: stk[i], ref: h.ref ?? null };
    }
  }
  const nowS = Math.floor(nowMs / 1000);
  const isNew = (r) => typeof r.createdAt === "number" && r.createdAt > nowS - NEW_S;
  const rowOf = (i) => {
    const n = byName.get(i), w = { how: why[i].how, ref: (Object.hasOwn(why[i], "shown") ? why[i].shown : why[i].ref) ?? null };
    return n ? { ...live[i], byName: true, narrative: n, why: w } : { ...tagged(live[i]), why: w };
  };
  // The post shown on a narrative card: of the coins that link a post that may be shown AND has words of its own (links
  // and pictures aside) or quotes a post that has (postOf's `quotes`), the runner's (the largest market cap), then the
  // most 5-minute buyers, then the mint: a minor member's post never heads the card while a bigger coin's can. A post that is only a link or a picture never leads a grouped card: it says nothing about the story, and the
  // card's counted line says more.
  // With sticky groups (`keep`) the post the card showed before comes first while a coin of the card still links it.
  // STORY_HEAD_FRESH (`headFresh`): a post HEAD_OLD_S or older (from its id) leads only when no coin of the card links a
  // younger post that may lead, the remembered one included (`stats.headFresh`: cards where that changed the post).
  let headSwaps = 0;
  const bestPost = (b, keep = null) => {
    const ord = [...b].sort((x, y) => mcapOf(y) - mcapOf(x) || (y.buyers5m ?? 0) - (x.buyers5m ?? 0) || byMint(x.mint, y.mint));
    if (keep != null) { const k = ord.findIndex((r) => (postIdOf(r) ?? null) === keep); if (k > 0) ord.unshift(...ord.splice(k, 1)); }
    let first = null;
    for (const r of ord) {
      const own = postIdOf(r) ?? null;
      const p = own != null ? post(own) : null;
      if (!(p && (wordCount(p.text) > 0 || p.quotes === true))) continue;
      const at = postTime(own, nowMs), out = { id: own, handle: p.handle, text: p.text, at, url: postUrl(own) };
      if (!headFresh) return out;
      const old = at == null || nowMs / 1000 - at >= HEAD_OLD_S; // no time (an id from before 2010, or ahead): never the younger
      if (!old) { if (first) headSwaps++; return out; }
      first ??= out;
    }
    return first;
  };
  const newCoins = (id) => { try { return Number(newCoins1hOf(id)) || 0; } catch { return 0; } };
  // Whether the coin `i` carries, now, the evidence of a remembered story `head` (headOf; sticky groups, head of the
  // file 6): a post it links itself, the family's parent (not a wide one), its tag (an unread coin:
  // the tag it is held for), a named thing it carries, a bursting word it carries, the same-name key while another coin has it.
  const carries = (head, i) => {
    if (!head) return false;
    const row = live[i], h = stk[i] != null ? hold[i] : null;
    try {
      switch (head.kind) {
        case "post": {
          if (head.id == null) return false;
          return ownPost[i] != null && String(ownPost[i]) === String(head.id);
        }
        case "family": case "child": {
          const pm = head.kind === "child" ? head.p?.mint : head.id;
          return pm != null && !wide(pm) && (row.parent?.mint === pm || row.mint === pm);
        }
        case "entity": return Number.isInteger(head.e?.id) && refsOfRow(row).some((r) => r?.id === head.e.id);
        case "burst": return typeof head.b?.stem === "string" && carriedOf(row).has(head.b.stem);
        case "twin": return typeof head.id === "string" && twinLive(`w:${head.id}`) && twinKey(row) === `w:${head.id}`;
        case "narrative": case "subject": {
          const sk = head.kind === "subject" ? (typeof head.key === "string" ? head.key : head.id) : null;
          const ok = (id) => (head.kind === "narrative" ? id === head.n?.id : (head.nids ?? []).includes(id) && !cutOut(sk, id));
          const t = tags.get(row.mint);
          if (t) return ok(t.id);
          return !!h && (h.how === "narrative" || h.how === "subject") && ok(h.nid);
        }
        default: return false;
      }
    } catch { return false; }
  };
  // A label from the reason a held coin `i` was remembered for (its hold, which still stands): what leads a card of held
  // coins only when no prior story of theirs stands any more. null when the hold does not say enough.
  const holdLabel = (i) => {
    const h = hold[i], row = live[i];
    if (!h || stk[i] == null) return null;
    const mk = (kind, id, extra) => ({ kind, key: storyKey(kind, id), id, idx: new Set(), from: i, ...extra });
    switch (h.how) {
      case "post": return h.postId != null && (post(h.postId) || unreadOk.has(String(h.postId))) ? mk("post", h.postId) : null;
      case "family": case "child": {
        if (typeof h.parent !== "string" || wide(h.parent)) return null;
        const self = row.mint === h.parent;
        const w = wakes.get(h.parent);
        return mk("child", h.parent, { p: { mint: h.parent, symbol: w?.symbol ?? (self ? row.symbol : row.parent?.symbol) ?? null, image: w?.image ?? (self ? row.image : row.parent?.image) ?? null } });
      }
      case "narrative": case "subject": {
        const t = tags.get(row.mint) ?? (Number.isInteger(h.nid) && h.how === "narrative" && typeof h.ref === "string" ? { id: h.nid, title: h.ref, theme: "other" } : null);
        return t ? mk("narrative", t.id, { n: { id: t.id, title: t.title, theme: t.theme } }) : null;
      }
      case "entity": case "parody": {
        if (!Number.isInteger(h.eid)) return null;
        const r = refsOfRow(row).find((x) => x?.id === h.eid);
        const name = r?.name ?? h.ref;
        return typeof name === "string" && name ? mk("entity", h.eid, { e: { id: h.eid, name, kind: r?.kind ?? null }, n: tags.get(row.mint) ?? null }) : null;
      }
      case "burst": {
        if (typeof h.ref !== "string" || !h.ref) return null;
        const hb = priorOf.get(stk[i])?.head?.b, word = hb?.stem === h.ref && typeof hb.word === "string" && hb.word ? hb.word : h.ref;
        return mk("burst", h.ref, { b: { stem: h.ref, since: bOpen.find((x) => x.stem === h.ref)?.since ?? null, word }, n: tags.get(row.mint) ?? null });
      }
      case "twin": {
        if (!twinOn || typeof h.ref !== "string" || !h.ref) return null;
        return mk("twin", h.ref, { t: { name: typeof row.name === "string" ? row.name : null, symbol: typeof row.symbol === "string" ? row.symbol : null }, n: tags.get(row.mint) ?? null });
      }
      default: return null;
    }
  };
  // the coins of `idx` in runner order: the largest market cap, then the most 5-minute buyers, then the mint
  const byRunner = (idx) => [...idx].sort((x, y) => mcapOf(live[y]) - mcapOf(live[x]) || (live[y].buyers5m ?? 0) - (live[x].buyers5m ?? 0) || byMint(live[x].mint, live[y].mint));
  // Sticky groups (head of the file, 6): a prior card whose story stands (its key's live label, or a coin of it carries
  // the remembered story) holds a coin only while that coin's OWN reason stands there too: the coin carries the card's
  // story itself, or another coin of the card (held in it or under its key's live label) carries the coin's reason now.
  // Else the hold is let go (`stats.released`): a coin that was bridged in by a coin now gone is placed afresh (its
  // reason's live label elsewhere, else loose), never held under a story it has nothing to do with.
  {
    // whether coin j carries, now, the reason held coin i was remembered for
    const reasonAt = (i, j) => {
      const h = hold[i];
      if (h.how === "subject") {
        if (!Array.isArray(h.nids)) return false;
        const t = tags.get(live[j].mint), hj = stk[j] != null ? hold[j] : null;
        return t ? h.nids.includes(t.id) : !!hj && (hj.how === "narrative" || hj.how === "subject") && h.nids.includes(hj.nid);
      }
      const L = holdLabel(i);
      return !!L && carries(L, j);
    };
    for (const [k, set] of held) {
      const head = priorOf.get(k)?.head, L = labels.get(k) ?? null;
      const card = [...new Set([...set, ...(L?.idx ?? [])])];
      if (!L && !card.some((j) => carries(head, j))) continue; // a dropped story: the orphan step below places its coins
      const off = [];
      for (const i of set) {
        if (carries(head, i) || card.some((j) => j !== i && reasonAt(i, j))) continue;
        off.push(i);
      }
      for (const i of off) { set.delete(i); stk[i] = null; hold[i] = null; released++; }
      if (!set.size) held.delete(k);
    }
  }
  // 3. One card per connected component of coins that share a label; a guest joins its label's component.
  const uf = unionFind(live.length);
  for (const L of labels.values()) uf.joinAll(L.idx);
  for (const [k, h] of held) uf.joinAll([...h, ...(labels.get(k)?.idx ?? [])]); // a prior card and its key's live label: one card, one key
  for (const [i, k] of guest) uf.joinAll([i, ...labels.get(k).idx]);
  // A prior card whose story no coin of it carries any more (head of the file, 6) and whose coins have no label of their
  // own: its coins go where the runner's own reason (holdLabel) points, never under the dropped story's key. That
  // reason's live label, else the prior card of that key, else the other dropped cards with the same reason: one
  // component, so the reason's story leads it under its own key (a narrative read again elsewhere: its card).
  const orphanTo = new Map(); // the hold label's key → the indices of the dropped prior cards that point to it
  for (const [k, h] of held) {
    if (!h.size || labels.has(k)) continue;
    const idx = [...h];
    if (idx.some((i) => lab[i].size || guest.has(i))) continue;
    const head = priorOf.get(k)?.head;
    if (idx.some((i) => carries(head, i))) continue;
    let L = null;
    for (const i of byRunner(idx)) { L = holdLabel(i); if (L) break; }
    if (!L || L.key === k) continue;
    const to = orphanTo.get(L.key) ?? [];
    to.push(...idx);
    orphanTo.set(L.key, to);
  }
  for (const [key, idx] of orphanTo) uf.joinAll([...idx, ...(labels.get(key)?.idx ?? []), ...(held.get(key) ?? [])]);
  const comps = new Map(); // root → indices, rank order
  let loose = [], noWhy = 0;
  for (let i = 0; i < live.length; i++) {
    if (due()) { yield "group:comps"; t0 = performance.now(); }
    const row = live[i];
    if (!lab[i].size && stk[i] == null && !guest.has(i)) { loose.push(tagged(row)); continue; }
    // the final sweep: a coin with nothing to say why it is in a card leaves it
    if (!why[i]) { noWhy++; loose.push(tagged(row)); continue; }
    const r = uf.find(i);
    let c = comps.get(r);
    if (!c) comps.set(r, c = []);
    c.push(i);
  }
  const usedKeys = new Set();
  let headsDropped = 0; // cards whose remembered story no coin carries any more: led by their own labels instead
  const cards = [], placed = sticky ? new Map() : null, kept = sticky ? new Map() : null; // mint → card key; card key → its memory
  for (const idx of comps.values()) {
    if (due()) { yield "group:cards"; t0 = performance.now(); }
    // the stories of the component, by the precedence: kind, then most coins (copies folded), most 5-minute buyers, key
    const keys = new Set();
    for (const i of idx) for (const k of lab[i]) keys.add(k);
    const partOf = (L, carried) => {
      let buyers5m = 0;
      for (const i of carried) buyers5m += live[i].buyers5m ?? 0;
      return { L, carried, folded: distinct(carried), buyers5m, coinsN: carried.length };
    };
    const parts = [...keys].map((k) => { const L = labels.get(k); return partOf(L, idx.filter((i) => L.idx.has(i))); })
      .sort((x, y) => KIND_RANK[x.L.kind] - KIND_RANK[y.L.kind] || y.folded - x.folded || y.buyers5m - x.buyers5m || byMint(x.L.key, y.L.key));
    // Sticky groups: a component that holds coins of prior cards keeps the key of the oldest of them (first placed, then
    // the key); that story leads the card (its live label, else the story as the card's memory has it), the rest follow.
    // A prior card leads only while its story stands: its live label is in the component, or a coin of the component
    // still carries the story's own evidence (carries: the post, the family, the tag, the named thing, the word). A
    // remembered head no current coin carries never heads a card (its coins keep together, the key and head then come
    // from the component's own labels, else from the runner's reason).
    let prior = null, oldest = null;
    const supported = new Map(); // prior key → whether its story stands in this component
    const standsHere = (k) => {
      if (!supported.has(k)) supported.set(k, parts.some((x) => x.L.key === k) || idx.some((i) => carries(priorOf.get(k).head, i)));
      return supported.get(k);
    };
    const older = (k, than) => { const a = Number(priorOf.get(k).at) || 0, b = Number(priorOf.get(than).at) || 0; return a < b || (a === b && byMint(k, than) < 0); };
    for (const i of idx) {
      const k = stk[i];
      if (k == null || k === prior) continue;
      if (oldest == null || older(k, oldest)) oldest = k;
      if (!standsHere(k)) continue;
      if (prior == null || older(k, prior)) prior = k;
    }
    if (prior != null) {
      const at = parts.findIndex((x) => x.L.key === prior);
      if (at >= 0) parts.unshift(...parts.splice(at, 1));
      else parts.unshift(partOf(rememberedLabel(prior, priorOf.get(prior).head), idx.filter((i) => stk[i] === prior || carries(priorOf.get(prior).head, i))));
    } else if (!parts.length) {
      // only held coins, and no prior story stands: the runner's own reason (then the next coin's) leads the card
      // under that reason's own key, never a dropped story's (a key names its story: lib/attention.mjs reads the series
      // by it, and step 3 joins it with that story's label when it comes back); a key another card has (or will have)
      // passes to the next coin's reason, and none left leaves the coins loose
      const taken = (k) => labels.has(k) || usedKeys.has(k) || [...(held.get(k) ?? [])].some((j) => !idx.includes(j));
      let L = null;
      for (const i of byRunner(idx)) {
        const c = holdLabel(i);
        if (c && !taken(c.key)) { L = c; break; }
      }
      if (!L) { released += idx.length; for (const i of idx) loose.push(tagged(live[i])); continue; }
      parts.push(partOf(L, idx.filter((i) => carries(L.head ?? headOf(L, {}, null), i) || i === L.from)));
    }
    if (prior == null && oldest != null) headsDropped++;
    const P = parts[0].L;
    usedKeys.add(P.key);
    // the card's family: of the waking families of its coins, the one whose coins brought the most 5-minute buyers, then the mint
    const famB = new Map();
    for (const i of idx) if (famOf.has(i)) famB.set(famOf.get(i), (famB.get(famOf.get(i)) ?? 0) + (live[i].buyers5m ?? 0));
    const fam = [...famB].sort((x, y) => y[1] - x[1] || byMint(x[0], y[0]))[0]?.[0] ?? null, w = fam == null ? null : wakes.get(fam);
    const family = w ? { mint: w.mint, symbol: w.symbol ?? null, image: w.image ?? null, startedAt: w.startedAt ?? null } : null;
    const grouped = P.kind === "narrative" || P.kind === "subject" || P.kind === "entity" || P.kind === "burst" || P.kind === "twin";
    const out = idx.map((i) => (grouped ? { ...rowOf(i), isNew: isNew(live[i]) } : rowOf(i)));
    const coins = foldCopies(out), t = totals(coins);
    let card;
    if (grouped) {
      let newN = 0;
      for (const i of idx) if (isNew(live[i])) newN++;
      // story updates (NARRATIVE_UPDATES, `updatePostOf(narrative id)`: its latest update's post when the card shows
      // updates, else null): that post is kept first, over the remembered one, while a coin of the card links it
      let keepPost = prior != null ? priorOf.get(prior).postId ?? null : null;
      if (updatePostOf && P.kind === "narrative") { try { keepPost = updatePostOf(P.n.id) ?? keepPost; } catch { /* the remembered post */ } }
      // a subject card (`subjectUpdates`, SUBJECT_UPDATES=on): the latest update of any of its narratives, asked with their ids
      else if (updatePostOf && subjectUpdates && P.kind === "subject" && P.nids?.size) { try { keepPost = updatePostOf([...P.nids]) ?? keepPost; } catch { /* the remembered post */ } }
      const common = { post: bestPost(out.filter((_, k) => !guest.has(idx[k])), keepPost), family, buyers5m: t.buyers5m, coinsN: t.coinsN, newN, olderN: idx.length - newN, coins };
      // its kind and about (NARRATIVE_KIND) once the narrative has one; without one the narrative reads as before
      if (P.kind === "narrative") card = { kind: "narrative", key: P.key, narrative: { id: P.n.id, title: P.n.title, theme: P.n.theme, newCoins1h: newCoins(P.n.id), ...(P.n.kind ? { kind: P.n.kind, about: P.n.about ?? null } : null) }, ...common };
      else if (P.kind === "entity") {
        // a named thing leads (the subject precedent): `narrative` titled by the thing, its id and theme the most-bought
        // tagged coin's that carries it (0 and "other" when none is tagged), `entity` the thing itself
        const lead = [...parts[0].carried].map((i) => out[idx.indexOf(i)]).filter((r) => r.narrative && !r.byName)
          .sort((x, y) => (y.buyers5m ?? 0) - (x.buyers5m ?? 0) || byMint(x.mint, y.mint))[0]?.narrative ?? (P.remembered ? P.n ?? null : null);
        card = {
          kind: "narrative", key: P.key,
          narrative: { id: lead?.id ?? 0, title: P.e.name, theme: lead?.theme ?? "other", newCoins1h: 0 },
          entity: { id: P.e.id, name: P.e.name, kind: P.e.kind ?? null },
          ...common,
        };
      } else if (P.kind === "burst") {
        // a bursting word leads (the named-thing precedent): `narrative` titled by the stem, its id and theme the
        // most-bought tagged carrier's (0 and "other" when none is tagged), `burst` the counts of its carriers here
        const carried = parts[0].carried, hw = bHows.get(P.key) ?? null;
        const lead = carried.map((i) => out[idx.indexOf(i)]).filter((r) => r.narrative && !r.byName)
          .sort((x, y) => (y.buyers5m ?? 0) - (x.buyers5m ?? 0) || byMint(x.mint, y.mint))[0]?.narrative ?? (P.remembered ? P.n ?? null : null);
        const nm = hw ? carried.filter((i) => hw.get(i) === "name") : [], deps = new Set(), times = [];
        // BURST_DATED=on: an undated coin is in the card but not among its deployers or its span
        for (const i of nm) { if (burstDated === "on" && !Number.isFinite(live[i]?.createdAt)) continue; const c = bOf(live[i]).creator; if (c) deps.add(c); const t = tOf(live[i]); if (t != null) times.push(t); }
        const b = P.b ?? P.head?.b ?? { stem: String(P.id), since: null };
        const word = typeof b.word === "string" && b.word ? b.word : b.stem; // the written word (lib/burst-links.mjs shownWord): the stem is only a key
        card = {
          kind: "narrative", key: P.key,
          narrative: { id: lead?.id ?? 0, title: word, theme: lead?.theme ?? "other", newCoins1h: 0 },
          burst: { stem: b.stem, word, coinsN: carried.length, named: nm.length, deployers: deps.size, spanS: times.length >= 2 ? Math.max(...times) - Math.min(...times) : null, since: bOpen.find((x) => x.stem === b.stem)?.since ?? b.since ?? null, windowS: bWindow },
          ...common,
        };
      } else if (P.kind === "twin") {
        // the same name and ticker leads (the burst precedent): `narrative` titled by the name as its most-bought coin
        // wrote it, its id and theme the most-bought tagged coin's (0 and "other" when none is tagged), `twin` the name,
        // the ticker, its coins here and their distinct deployers (`creatorOf`, else the burst look-up's; unknown: none)
        const carried = parts[0].carried, rs = carried.map((i) => out[idx.indexOf(i)]);
        const byBought = (x, y) => (y.buyers5m ?? 0) - (x.buyers5m ?? 0) || byMint(x.mint, y.mint);
        const lead = rs.filter((r) => r.narrative && !r.byName).sort(byBought)[0]?.narrative ?? (P.remembered ? P.n ?? null : null);
        const top = [...rs].sort(byBought)[0], kept = P.t ?? P.head?.t ?? null;
        const name = typeof top?.name === "string" && top.name ? top.name : kept?.name ?? String(P.id), symbol = typeof top?.symbol === "string" && top.symbol ? top.symbol : kept?.symbol ?? null;
        const deps = new Set();
        for (const i of carried) { const c = creatorAt(live[i]); if (c) deps.add(c); }
        card = {
          kind: "narrative", key: P.key,
          narrative: { id: lead?.id ?? 0, title: name, theme: lead?.theme ?? "other", newCoins1h: 0 },
          twin: { name, symbol, coinsN: carried.length, deployers: deps.size },
          ...common,
        };
      } else {
        // a subject: its narratives listed as `angles` (most 5-minute buyers first) over the coins that carry it;
        // `narrative.id` / `theme` are the leading angle's, `newCoins1h` the angles' sum
        const per = new Map(); // narrative id → { id, title, theme, buyers5m, coinsN }
        for (const c of foldCopies(parts[0].carried.map((i) => out[idx.indexOf(i)]))) {
          const n = c.narrative ?? (P.remembered ? P.n : null); // a remembered subject's coin may carry no tag now
          if (!n) continue;
          const x = per.get(n.id) ?? { id: n.id, title: n.title, theme: n.theme, buyers5m: 0, coinsN: 0 };
          const one = totals([c]);
          x.buyers5m += one.buyers5m; x.coinsN += one.coinsN; per.set(n.id, x);
        }
        const angles = [...per.values()].sort((x, y) => y.buyers5m - x.buyers5m || y.coinsN - x.coinsN || x.id - y.id);
        card = {
          kind: "narrative", key: P.key,
          narrative: { id: angles[0].id, title: P.s.title, theme: angles[0].theme, newCoins1h: [...P.nids].reduce((s, id) => s + newCoins(id), 0) },
          subject: { key: P.key, title: P.s.title, angles: angles.map(({ id, title, buyers5m, coinsN }) => ({ id, title, buyers5m, coinsN })) },
          ...common,
        };
        // every narrative of the subject (not sent): lib/coinrows.mjs reads their updates as one timeline (SUBJECT_UPDATES)
        Object.defineProperty(card.subject, "nids", { value: [...(P.nids ?? [])], enumerable: false, configurable: true });
      }
    } else if (P.kind === "child") {
      // a parent coin and its children launched during its story, when nothing else holds them: a family card under its
      // own key ("c:<parent mint>")
      const one = tagOf ? out.reduce((s, r) => (s === undefined ? r.narrative ?? null : s && r.narrative?.id === s.id ? s : null), undefined) ?? null : undefined;
      const pf = P.p ?? P.head?.p ?? null;
      card = {
        kind: "family", key: P.key, post: null,
        family: family ?? (pf ? { mint: pf.mint, symbol: pf.symbol ?? null, image: pf.image ?? null, startedAt: null } : null),
        buyers5m: t.buyers5m, coinsN: t.coinsN, coins,
        ...(one === undefined ? null : { narrative: one }),
      };
    } else {
      const p = P.kind === "post" ? post(P.id) : null;
      // With tagging: the narrative every coin of the card shares, else null. Without: no such field.
      const one = tagOf ? out.reduce((s, r) => (s === undefined ? r.narrative ?? null : s && r.narrative?.id === s.id ? s : null), undefined) ?? null : undefined;
      // an unread post's story (STORY_POST_UNREAD=on): its id, time and address, no handle or text yet (`unread`)
      const stub = !p && P.kind === "post" && unreadOk.has(String(P.id));
      card = {
        kind: P.kind, key: P.key,
        post: p ? { id: P.id, handle: p.handle, text: p.text, at: postTime(P.id, nowMs), url: postUrl(P.id) } : stub ? { id: P.id, handle: null, text: "", at: postTime(P.id, nowMs), url: postUrl(P.id), unread: true } : null,
        family, buyers5m: t.buyers5m, coinsN: t.coinsN, coins,
        ...(one === undefined ? null : { narrative: one }),
      };
    }
    if (parts.length > 1) {
      card.keys = parts.map((x) => x.L.key);
      card.parts = parts.map((x) => ({ kind: x.L.kind, key: x.L.key, title: partTitle(x.L, post, wakes), coinsN: x.coinsN, buyers5m: x.buyers5m }));
    }
    cards.push(card);
    if (sticky) {
      // only coins with a firm reason are remembered: a guest (by name) is asked afresh each build; a held coin keeps the
      // reason it was first remembered for, the others the reason they stand on now
      for (const i of idx) {
        const w = why[i], row = live[i];
        if (w.how === "name") continue;
        const h = w.how === "held" ? hold[i] : null;
        const subj = !h && w.how === "subject" ? labels.get(w.key) : null;
        placed.set(row.mint, h
          ? { key: card.key, how: h.how, ref: h.ref ?? null, nid: h.nid ?? null, postId: h.postId ?? null, parent: h.parent ?? null, ...(Array.isArray(h.nids) ? { nids: h.nids } : null), ...(Number.isInteger(h.eid) ? { eid: h.eid } : null) }
          : { key: card.key, how: w.how, ref: w.ref ?? null, nid: tags.get(row.mint)?.id ?? null, postId: ownPost[i] ?? null, parent: w.self ? row.mint : famOf.get(i) ?? row.parent?.mint ?? null, ...(subj ? { nids: [...subj.nids] } : null), ...(Number.isInteger(w.eid) ? { eid: w.eid } : null) });
      }
      kept.set(card.key, { head: P.remembered ? P.head : headOf(P, card, partTitle(P, post, wakes)), postId: card.post?.id ?? null });
    }
  }
  cards.sort((x, y) => y.buyers5m - x.buyers5m || y.coinsN - x.coinsN || byMint(x.key, y.key));
  yield "group:cards"; t0 = performance.now();
  // 5b. Copies of a card's coin among the loose and dust rows join that card, under that coin.
  const folded = foldIntoCards(cards, foldCopies(loose), nowS), dustLeft = foldIntoCards(cards, dust, nowS);
  return {
    // keepAll (the gate, the story links, the eval tools; never sent): the same cards and loose rows under the names they read
    cards, ...(keepAll ? { all: cards, looseAll: folded } : {}), loose: folded, dust: dustLeft.slice(0, DUST_MAX), themes: cardThemes(cards), hidden: { dust: dustLeft.length, cards: 0, loose: 0 },
    // counters (not part of the body): coins in a card by name (guests), remembered coins let go because their reason no
    // longer stands, coins swept out of a card for want of a reason (0 by construction)
    stats: { byName: guest.size, released, noWhy, ...(noGuests ? { guestsSkipped } : null), ...(headSwaps ? { headFresh: headSwaps } : null), ...(unread ? { unread } : null), ...(headsDropped ? { headsDropped } : null), ...(bridges.cut || bridges.held ? { bridges } : null), ...(linkStats ? { links: linkStats } : null), ...(burstStats ? { bursts: burstStats } : null), ...(affairs === "on" || affairs === "shadow" ? { affairs: affairStats } : null), ...(twinStats ? { sameName: twinStatsOut(twinStats, labels, live) } : null) },
    // with sticky groups, for the caller's memory (never sent): `placed` every coin of every card with a firm reason
    // (copies included, the cards not listed too; guests never) → { key (its card's), how, ref, nid, postId, parent,
    // nids? }; `kept` each card's key → { head (headOf), postId (the post it shows) }; `liveKeys` the key of every label
    // that carries a coin now
    ...(sticky ? { placed, kept, liveKeys: new Set(labels.keys()) } : null),
  };
}

/**
 * SAME_NAME=on: the counters (`{ mode, groups, guardCut, nameOnly }`) with, not enumerated (the shadow comparison reads
 * it, health never), `twins`: the same-name labels left, most coins first then the key, each `{ key, mints }`.
 */
function twinStatsOut(st, labels, live) {
  const twins = [];
  for (const L of labels.values()) if (L.kind === "twin" && L.idx.size) twins.push({ key: L.key, mints: [...L.idx].sort((a, b) => a - b).map((i) => live[i].mint) });
  twins.sort((x, y) => y.mints.length - x.mints.length || byMint(x.key, y.key));
  const out = { ...st };
  Object.defineProperty(out, "twins", { value: twins, enumerable: false, configurable: true });
  return out;
}

/**
 * What a card's memory keeps of its leading story (sticky groups): `{ kind, id, title, n?, s?, nids? }` (`n`: a
 * narrative's tag, or a subject card's leading angle), enough to lead the card again (rememberedLabel) while no coin
 * carries that story's label.
 */
function headOf(L, card, title) {
  const h = { kind: L.kind, id: L.id, title: title ?? null };
  if (L.kind === "narrative") h.n = { id: L.n.id, title: L.n.title, theme: L.n.theme };
  if (L.kind === "subject") {
    h.s = { key: L.s.key, title: L.s.title }; h.nids = [...L.nids];
    const a = card.subject?.angles?.[0];
    if (a) h.n = { id: a.id, title: a.title, theme: card.narrative?.theme ?? null };
  }
  if (L.kind === "entity") {
    h.e = { id: L.e.id, name: L.e.name, kind: L.e.kind ?? null };
    if (card.narrative?.id > 0) h.n = { id: card.narrative.id, title: card.narrative.title, theme: card.narrative.theme };
  }
  if (L.kind === "child") h.p = { mint: L.p.mint, symbol: L.p.symbol ?? null, image: L.p.image ?? null };
  if (L.kind === "burst") {
    h.b = { stem: L.b.stem, since: L.b.since ?? null, word: L.b.word ?? L.b.stem };
    if (card.narrative?.id > 0) h.n = { id: card.narrative.id, title: card.narrative.title, theme: card.narrative.theme };
  }
  if (L.kind === "twin") {
    h.t = { name: card.twin?.name ?? L.t?.name ?? null, symbol: card.twin?.symbol ?? L.t?.symbol ?? null };
    if (card.narrative?.id > 0) h.n = { id: card.narrative.id, title: card.narrative.title, theme: card.narrative.theme };
  }
  return h;
}
const nOk = (n) => !!n && Number.isInteger(n.id) && typeof n.title === "string";
/** Whether a card's memory can lead a card again: a known kind, a narrative's or a subject's own fields. */
function headOk(h) {
  if (!h || !Object.hasOwn(KIND_RANK, h.kind)) return false;
  if (h.kind === "narrative") return nOk(h.n);
  if (h.kind === "subject") return nOk(h.n) && typeof h.s?.key === "string" && typeof h.s.title === "string";
  if (h.kind === "entity") return !!h.e && Number.isInteger(h.e.id) && typeof h.e.name === "string";
  if (h.kind === "child") return typeof h.p?.mint === "string";
  if (h.kind === "burst") return typeof h.b?.stem === "string" && !!h.b.stem;
  if (h.kind === "twin") return typeof h.id === "string" && !!h.id;
  return h.id != null;
}
/** A label made from a card's memory (headOf): the story leads its card again although no coin carries it now. */
function rememberedLabel(key, head) {
  const L = { kind: head.kind, key, id: head.id, idx: new Set(), remembered: true, head };
  if (head.kind === "narrative") L.n = head.n;
  if (head.kind === "subject") { L.s = head.s; L.nids = new Set(head.nids ?? []); L.n = head.n ?? null; }
  if (head.kind === "entity") { L.e = head.e; L.n = head.n ?? null; }
  if (head.kind === "child") L.p = head.p;
  if (head.kind === "burst") { L.b = head.b; L.n = head.n ?? null; }
  if (head.kind === "twin") { L.t = head.t ?? null; L.n = head.n ?? null; }
  return L;
}

/** A part's title: the narrative's or subject's title, the named thing's name, the same name as written, the post's handle, the family's (or a child label's parent's) ticker (null when unknown). */
function partTitle(L, post, wakes) {
  if (L.kind === "narrative") return L.n.title;
  if (L.kind === "subject") return L.s.title;
  if (L.kind === "entity") return L.e?.name ?? L.head?.title ?? null;
  if (L.kind === "child") return L.p?.symbol ?? L.head?.title ?? null;
  if (L.kind === "burst") return L.b?.word ?? L.b?.stem ?? L.head?.title ?? null;
  if (L.kind === "twin") return L.t?.name ?? L.head?.title ?? null;
  if (L.kind === "post") return post(L.id)?.handle ?? L.head?.title ?? null;
  return wakes.get(L.id)?.symbol ?? L.head?.title ?? null;
}

/**
 * The memory view `sticky` read for every row of `live` now (holdOf of each mint, cardOf of each key a hold names): the
 * same answers later, what a build records meanwhile aside. A look-up that threw throws again; anything else is asked.
 */
function frozenSticky(sticky, live) {
  const holds = new Map(), cardsOf = new Map();
  const ask = (memo, f, k) => {
    let a = memo.get(k);
    if (!a) { try { a = { ok: true, v: f(k) }; } catch (e) { a = { ok: false, e }; } memo.set(k, a); }
    if (!a.ok) throw a.e;
    return a.v;
  };
  const holdOf = (m) => ask(holds, (x) => sticky.holdOf(x), m), cardOf = (k) => ask(cardsOf, (x) => sticky.cardOf(x), k);
  for (const row of live) {
    let h = null;
    try { h = holdOf(row.mint); } catch { continue; }
    if (typeof h?.key === "string") { try { cardOf(h.key); } catch { /* asked: throws again when read */ } }
  }
  return { holdOf, cardOf };
}

/**
 * The chaining guard's graph (step 3): coins 0..n-1, then one node per label of `LS` (linked to its coins), then one per
 * prior card of `HS` (`{ idx, label }`: linked to its coins and to label `label`, -1 for none). One depth-first walk
 * from the labels gives each node's entry order, its subtree's last entry and its low point, so the pieces the graph
 * falls into without label `li` are read off at once: a child of the label in the walk whose subtree reaches nothing
 * above the label is a piece of its own (named by that child), the rest of the label's component is one piece (-1).
 * `deg[i]`: how many labels and prior cards hold coin i. `around(li)` → the piece of a node; `members(li, per)` → piece
 * → its coins in index order, for the pieces in `per`.
 */
export function cutGraph(n, LS, HS) {
  const N = n + LS.length + HS.length, adj = Array.from({ length: N }, () => []), deg = new Int32Array(n);
  LS.forEach((L, j) => { const v = n + j; for (const i of L.idx) { adj[v].push(i); adj[i].push(v); deg[i]++; } });
  HS.forEach((H, j) => {
    const v = n + LS.length + j;
    for (const i of H.idx) { adj[v].push(i); adj[i].push(v); deg[i]++; }
    if (H.label >= 0) { adj[v].push(n + H.label); adj[n + H.label].push(v); }
  });
  const disc = new Int32Array(N).fill(-1), low = new Int32Array(N), last = new Int32Array(N), up = new Int32Array(N).fill(-1);
  const kids = new Map(), root = new Int32Array(N).fill(-1), order = [], coinsOf = new Map(); // node → its walk children; root → its coins
  const stack = [], at = [];
  for (let s = n; s < n + LS.length; s++) {
    if (disc[s] >= 0) continue;
    const cs = [];
    coinsOf.set(s, cs);
    disc[s] = low[s] = order.length; order.push(s); root[s] = s;
    stack.push(s); at.push(0);
    while (stack.length) {
      const v = stack[stack.length - 1], k = at[at.length - 1];
      if (k < adj[v].length) {
        at[at.length - 1] = k + 1;
        const w = adj[v][k];
        if (disc[w] < 0) {
          disc[w] = low[w] = order.length; order.push(w); up[w] = v; root[w] = s;
          if (w < n) cs.push(w);
          let ks = kids.get(v);
          if (!ks) kids.set(v, ks = []);
          ks.push(w);
          stack.push(w); at.push(0);
        } else if (w !== up[v] && disc[w] < low[v]) low[v] = disc[w];
      } else {
        stack.pop(); at.pop();
        last[v] = order.length - 1;
        const p = up[v];
        if (p >= 0 && low[v] < low[p]) low[p] = low[v];
      }
    }
    cs.sort((a, b) => a - b);
  }
  const around = (li) => {
    const v = n + li, ks = kids.get(v) ?? [], dv = disc[v];
    return (x) => {
      const d = disc[x];
      if (!(d > dv && d <= last[v])) return -1;
      let lo = 0, hi = ks.length - 1; // the last child entered at or before x
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (disc[ks[mid]] <= d) lo = mid; else hi = mid - 1; }
      const c = ks[lo];
      return low[c] >= dv ? c : -1;
    };
  };
  const members = (li, per) => {
    const v = n + li, pieceOf = around(li), out = new Map();
    for (const r of per.keys()) out.set(r, []);
    if (out.has(-1)) { const m = out.get(-1); for (const i of coinsOf.get(root[v])) if (i !== v && pieceOf(i) === -1) m.push(i); }
    for (const [r, m] of out) {
      if (r === -1) continue;
      for (let d = disc[r]; d <= last[r]; d++) if (order[d] < n) m.push(order[d]);
      m.sort((a, b) => a - b);
    }
    return out;
  };
  return { deg, around, members };
}

/**
 * Whether coin `i` holds label `L` by a strong link (3b): a narrative or a subject, the same name and ticker (SAME_NAME:
 * joined like copies, never an identity of its own), or a post the coin links itself (`ownPost[i]`); a waking family's post, a family, a child, a named thing and a burst are weaker links.
 */
function strongIn(L, i, ownPost) {
  return L.kind === "narrative" || L.kind === "subject" || L.kind === "twin" || (L.kind === "post" && ownPost[i] != null && storyKey("post", ownPost[i]) === L.key);
}

/**
 * Whether post text `text` names coin `row` (3b): its ticker as a word of its own (with or without "$", 2+ letters), or
 * its whole name (4+ characters), any case.
 */
export function namesCoin(text, row) {
  if (typeof text !== "string" || !text || !row) return false;
  // links glue to the word before them ("infinitehttps://t.co/q"): they end a word, and are never read as words
  const t = ` ${text.toLowerCase().replace(/https?:\/\/\S*/g, " ")} `;
  const word = (w, pre = "") => new RegExp(`[^\\p{L}\\p{N}$]${pre}${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(t);
  const sym = typeof row.symbol === "string" ? row.symbol.trim().replace(/^\$+/, "").toLowerCase() : "";
  // the ticker: as $TICKER (2+ letters), or bare only with 4+ letters and not an everyday or launchpad word
  if (sym.length >= 2 && word(sym, "\\$")) return true;
  if (sym.length >= 4 && !COMMON_WORDS.has(sym) && word(sym)) return true;
  // the name: as whole words, and only a name with a word of its own (one word: 5+ letters; several: one of 4+), never
  // everyday or launchpad words alone ("Pump" in "pump.fun", "Moon", "Go Up")
  const name = typeof row.name === "string" ? row.name.trim().toLowerCase().replace(/\s+/g, " ") : "";
  const words = name.split(" ");
  if (!words.some((w) => w.length >= (words.length > 1 ? 4 : 5) && !COMMON_WORDS.has(w))) return false;
  return word(name);
}
// words a post uses whatever coin it is about: a ticker or one-word name equal to one never shows the post names it
const COMMON_WORDS = new Set([
  "about", "after", "again", "being", "below", "bitcoin", "bonded", "bonding", "bought", "chart", "check", "coins", "crypto", "degen", "every",
  "first", "going", "great", "happy", "holder", "holders", "launch", "listen", "market", "meme", "memes", "memecoin", "memecoins", "money",
  "moonshot", "never", "other", "people", "price", "pump", "pumpfun", "pumping", "really", "right", "runner", "seller", "sells", "should",
  "solana", "still", "thing", "think", "token", "tokens", "today", "trade", "trading", "trenches", "wallet", "where", "which", "while", "world", "would",
  // four letters (a bare ticker of four letters counts unless it is one of these)
  "also", "back", "been", "best", "bond", "buys", "call", "coin", "come", "cult", "dead", "dev", "devs", "does", "done", "dump", "each", "even",
  "ever", "fast", "find", "fire", "free", "from", "full", "fund", "game", "gone", "good", "hard", "have", "here", "high", "hold", "home", "hype",
  "into", "just", "keep", "kind", "king", "last", "life", "like", "live", "long", "look", "love", "made", "make", "many", "meme", "mint", "moon",
  "more", "most", "much", "must", "need", "news", "next", "only", "over", "play", "pump", "real", "rich", "said", "same", "says", "sell", "send",
  "sent", "some", "soon", "such", "sure", "take", "team", "than", "that", "them", "then", "they", "this", "time", "very", "want", "week", "well",
  "went", "what", "when", "will", "with", "word", "work", "year", "your",
]);

/** Union-find over 0..n-1 (path halving, union by size). */
function unionFind(n) {
  const up = Array.from({ length: n }, (_, i) => i), size = new Array(n).fill(1);
  const find = (i) => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  const join = (a, b) => { a = find(a); b = find(b); if (a === b) return; if (size[a] < size[b]) [a, b] = [b, a]; up[b] = a; size[a] += size[b]; };
  return { find, joinAll: (idx) => { let first = null; for (const i of idx) { if (first == null) first = i; else join(first, i); } } };
}

/** `[{ theme, cards }]`: the themes of the narrative cards, most cards first. */
export function cardThemes(cards) {
  const byTheme = new Map();
  for (const c of cards) if (c.kind === "narrative") byTheme.set(c.narrative.theme, (byTheme.get(c.narrative.theme) ?? 0) + 1);
  return [...byTheme].map(([theme, n]) => ({ theme, cards: n })).sort((x, y) => y.cards - x.cards || byMint(x.theme, y.theme));
}

/**
 * 5b: each row of `rows` (loose rows, folded, or dust rows with `reason`) whose copyKey is a coin's of `cards` (the
 * first card in the given order that has it) is folded under that coin as a copy, with its own copies (a dust row's
 * copies carry `dust`: its reason); the card's coin keeps leading (it is the story's coin), its copies stay deepest
 * first, and the card's `buyers5m`, `coinsN` (and a grouped card's `newN` / `olderN`) count them, a dust copy excepted
 * (shown only). Returns the rows
 * left, in order. The cards are changed in place (their rows are this build's own objects).
 */
export function foldIntoCards(cards, rows, nowS) {
  if (!rows.length || !cards.length) return rows;
  const at = new Map(); // copyKey -> { card, i (the coin's index in card.coins) }
  for (const card of cards) (card.coins ?? []).forEach((r, i) => { const k = copyKey(r); if (k != null && !at.has(k)) at.set(k, { card, i }); });
  if (!at.size) return rows;
  const left = [], touched = new Set();
  for (const r of rows) {
    const k = copyKey(r), hit = k == null ? null : at.get(k);
    if (!hit) { left.push(r); continue; }
    const lead = hit.card.coins[hit.i], dust = r.reason ? { dust: r.reason } : null;
    const add = [{ mint: r.mint, createdAt: r.createdAt ?? null, firstSeenAt: r.firstSeenAt ?? null, liqUsd: r.liqUsd ?? null, buyers5m: r.buyers5m ?? 0, buyers: r.tf?.buyers ?? 0, ...dust }, ...(r.copies ?? []).map((c) => (dust ? { ...c, ...dust } : c))];
    const copies = [...(lead.copies ?? []), ...add].sort((a, b) => liq(b) - liq(a) || (b.buyers5m ?? 0) - (a.buyers5m ?? 0) || byMint(a.mint, b.mint));
    hit.card.coins[hit.i] = { ...lead, copies };
    if (Number.isFinite(hit.card.newN) && !dust) { const fresh = add.filter((c) => typeof c.createdAt === "number" && c.createdAt > nowS - NEW_S).length; hit.card.newN += fresh; hit.card.olderN += add.length - fresh; }
    touched.add(hit.card);
  }
  for (const card of touched) { const t = totals(card.coins); card.buyers5m = t.buyers5m; card.coinsN = t.coinsN; }
  return left;
}
