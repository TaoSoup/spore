// The same-name coins of one New card (GET /api/new `group`, a server with GROUP_ROWS=on; lib/discover-new.ts picks the lead
// and holds the card still): what each row says in its two small slots (where the creator fee goes, what the coin is priced
// in), the tag of the second row, the footer, the lines of the detail panel, and the opened list between reads. Pure: no
// React, no DOM (test/discover-group.test.mts). components/DiscoverGroup.tsx draws it.
//
// Every row is compared with the lead the page draws, not with the server's first (the reader's minimums can differ): a value
// that differs is bright, one that is the same is faint, one that cannot be compared is in the normal ink. Two "other wallet"
// or two "split" fees can be different wallets, so they are never called the same; a fee not read yet is never compared.
// Facts only: no word here says a coin is right, safe or real. Every name, ticker and quote is outside text (plain()).
import type { CardGroup, CoinHolders, CoinReward, GroupFacts, GroupPair, GroupRow, GroupSecond, GroupTag, NewCard, NewGroup, OldFacts, OldMatch, OldRow, StoryRowG, TickReason, TickRow } from "./api";
import { rowAge, safetyChips, storyRuleText, type StoryShown } from "./discover";
import { GROUP_LAUNCH_MIN, bornAt, broad, groupMore, holdersText, isOld, nameKey, plain, top10Text, type ShownGroup } from "./discover-new";
import { count, plural, short, usd } from "./format";

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const whole = (n: unknown): number => (finite(n) && n > 0 ? Math.floor(n) : 0);
/// Dollars of a slim row: no cents ("$825", "$18.6K").
const dollars = (n: number | null | undefined): string => (finite(n) && n >= 1 && n < 999.5 ? `$${Math.round(n)}` : usd(n));

// ---- the two slots of a row's second line

/// One coin as the group compares it, whichever row it comes from.
export type GroupCoin = Omit<GroupFacts, "live"> & { mint: string; pair: GroupPair | null; fee: CoinReward | null };
export type FeeIcon = "creator" | "holders" | "github" | "charity" | "other" | "split" | "unread";
/// `state`: "same" / "dif" against the lead, "plain" when there is nothing to compare with, "faint" for a default or a fee not read.
export type SlotState = "same" | "dif" | "plain" | "faint";
export type FeeSlot = { icon: FeeIcon; text: string; words: string; state: SlotState };
export type PairSlot = { mint: string | null; image: string | null; text: string; state: SlotState };
export type GroupLine = { fee: FeeSlot; pair: PairSlot | null; few: string | null; badge: PairSlot | null; say: string };

const FEE_ICON: Record<CoinReward["kind"], FeeIcon> = { holders: "holders", creator: "creator", charity: "charity", donation: "charity", github: "github", split: "split", other: "other" };
const feeKind = (r: CoinReward | null | undefined): CoinReward["kind"] | null => (r && typeof r === "object" && Object.prototype.hasOwnProperty.call(FEE_ICON, r.kind) ? r.kind : null);
const feeName = (r: CoinReward): string => plain(r.name, 80).replace(/^@/, "").replace(/,? Inc\.?$/i, "");
/// The fee target: `text` beside its icon, `words` in a sentence ("Fee goes to ...").
export function feeWords(r: CoinReward | null | undefined): { icon: FeeIcon; text: string; words: string } {
  const k = feeKind(r);
  if (!k) return { icon: "unread", text: "not read", words: "not read yet" };
  const icon = FEE_ICON[k], name = feeName(r!);
  switch (k) {
    case "creator": return { icon, text: "creator", words: "the coin's creator" };
    case "holders": return { icon, text: "holders", words: "the coin's holders" };
    case "github": return name ? { icon, text: `@${name}`, words: `GitHub account @${name}` } : { icon, text: "GitHub account", words: "a GitHub account" };
    case "charity": return name ? { icon, text: name, words: `${name} (charity)` } : { icon, text: "charity", words: "a charity" };
    case "donation": return { icon, text: "donate.gg", words: "a donation through donate.gg" };
    case "split": return { icon, text: "split", words: "several targets" };
    case "other": return { icon, text: "other wallet", words: "another wallet" };
  }
}
/// How a fee compares with the lead's: the same kind and, where it has one, the same name; null when that cannot be said.
export function sameFee(a: CoinReward | null | undefined, b: CoinReward | null | undefined): boolean | null {
  const x = feeKind(a), y = feeKind(b);
  if (!x || !y) return null;
  const named = (k: string) => k === "charity" || k === "donation" ? "charity" : k;
  if (named(x) !== named(y)) return false;
  if (x === "creator" || x === "holders") return true;
  if (x === "other" || x === "split") return null;
  const m = feeName(a!).toLowerCase(), n = feeName(b!).toLowerCase();
  return m && n ? m === n : null;
}

const SOL = "So11111111111111111111111111111111111111112";
const PAIR_NAME: Record<string, string> = {
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": "Bitcoin", // Wrapped BTC (Wormhole)
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC", Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
};
const pairMint = (p: GroupPair | null | undefined): string | null => (p && typeof p.mint === "string" && p.mint && p.mint !== SOL ? p.mint : null);
/// What a coin is priced in, as people call it: "Bitcoin", "McDonald's" (not "McDonald's xStock"); SOL when the pair is null.
export function pairName(p: GroupPair | null | undefined): string {
  const m = pairMint(p);
  if (!m) return "SOL";
  if (Object.prototype.hasOwnProperty.call(PAIR_NAME, m)) return PAIR_NAME[m];
  const name = plain(p!.name, 60).replace(/ - Backpack Securities$/i, "").replace(/ (xStock|PreStocks)$/i, "").replace(/ ?\(Wormhole\)$/i, "").replace(/^Wrapped /i, "").trim();
  return name || plain(p!.symbol, 20) || short(m);
}
/// Over half of a coin's 24 h volume from its 3 biggest wallets: said on the row, in the pair's place.
export const FEW_PCT = 50;
const pct = (n: number | null | undefined): number | null => (finite(n) && n >= 0 ? Math.round(Math.min(100, n)) : null);
const fewText = (n: number | null | undefined): string | null => { const p = pct(n); return p !== null && p > FEW_PCT ? `${p}% from 3 wallets` : null; };

/// The second line of a row. `lead`: the coin it is compared with; null for the lead itself.
export function groupLine(c: GroupCoin, lead: GroupCoin | null): GroupLine {
  const f = feeWords(c.fee), m = pairMint(c.pair), same = lead ? sameFee(c.fee, lead.fee) : null;
  const state: SlotState = f.icon === "unread" || (!lead && f.icon === "creator") ? "faint" : same === null ? "plain" : same ? "same" : "dif";
  const pairDif = !!lead && pairMint(lead.pair) !== m, few = fewText(c.top3Pct);
  const shown: PairSlot | null = m || pairDif ? { mint: m, image: m && typeof c.pair!.image === "string" ? c.pair!.image : null, text: pairName(c.pair), state: !lead ? "plain" : pairDif ? "dif" : "same" } : null;
  const cmp = (s: boolean | null): string => (s === null || !lead ? "" : s ? ", same as the new coin" : ", different from the new coin");
  const say = [`Fee ${f.icon === "unread" ? "target" : "goes to"} ${f.words}${cmp(same)}.`, `Priced in ${pairName(c.pair)}${cmp(!pairDif)}.`, few ? `${few} of 24 hour volume.` : "", "Details"].filter(Boolean).join(" ");
  return { fee: { ...f, state }, pair: few ? null : shown, few, badge: few ? shown : null, say };
}

// ---- the detail panel: one fact a line, only what is known

/// `k` null: a sentence of its own. `sub`: quieter lines under the value.
export type DetailLine = { k: string | null; v: string; sub?: string[] };
export const OG_TEXT = "Older and clearly the most traded once each coin's 3 biggest wallets are left out. A fact about trading, not a verdict.";
/// The tags of the second row, with what each one measures.
export const GROUP_TAG: Record<GroupTag, { label: string; text: string }> = {
  og: { label: "OG", text: OG_TEXT },
  most: { label: "Most traded", text: "The most 24 h volume of this name, with each coin's 3 biggest wallets left out." },
  also: { label: "Also trading", text: "Another coin of this name that trades now." },
  tick: { label: "Same ticker", text: "Another name with this card's ticker, linked by what the two share. Spore does not know if the two are about the same thing." },
  old: { label: "Older", text: "An older coin with this card's ticker or name that traded after the new coin launched." },
};
/// An older coin (OG_WOKE): its tag by its state before the new coin launched. Not "OG": that word is for the first of a meme.
export const OLD_TAG: Record<OldFacts["state"], { label: string; text: string }> = {
  woke: { label: "Older · woke now", text: "An older coin with this card's ticker or name. It had under $500 of trading in the 24 h before the new coin launched, and trades again since. A fact about timing, not a verdict." },
  trading: { label: "Older · trading", text: "An older coin with this card's ticker or name that was already trading when the new coin launched. A fact about timing, not a verdict." },
};
/// Which fields of the older coin equal the new coin's.
export const OLD_MATCH: Record<OldMatch, string> = { tt: "same ticker", nn: "same name", nt: "its ticker is the new coin's name", tn: "its name is the new coin's ticker" };
/// The tag as drawn: a same-ticker row with more broad volume than every other coin of the card says so too; an older coin its state.
export const tagLabel = (tag: GroupTag, most?: boolean, old?: OldFacts | null): string => (tag === "tick" && most ? "Same ticker · most traded" : tag === "old" && isOld(old) ? OLD_TAG[old.state].label : GROUP_TAG[tag].label);
/// What the tag means, in a sentence.
export const tagText = (tag: GroupTag, old?: OldFacts | null): string => (tag === "old" && isOld(old) ? OLD_TAG[old.state].text : GROUP_TAG[tag].text);
/// "Nov 10, 2026": the day Spore has known a coin from.
const day = (s: number): string => new Date(s * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
/// An older coin's age when its launch was not seen: at least the time Spore has known it ("35d+").
export function knownAge(knownSince: number, nowS: number): { text: string; title: string } {
  return { text: `${rowAge({ createdAt: knownSince, firstSeenAt: null }, nowS).text}+`, title: `Launch not seen. Spore has known this coin since ${day(knownSince)}.` };
}

// ---- same ticker (a server with SAME_TICKER=on): why a coin of another name is linked

/// The links on the row, short, in the server's order; and as part of a sentence ("Linked because it ...").
export const TICK_WHY: Record<TickReason, string> = {
  post: "links the same X post", picture: "uses the same picture", launcher: "launched by the same wallet",
  rare: "ticker rarely used before", hour: "launched in the same hour", name: "its ticker is this card's name",
};
const TICK_BECAUSE: Record<TickReason, string> = {
  post: "links the same X post", picture: "uses the same picture", launcher: "was launched by the same wallet",
  rare: "has a ticker rarely used before", hour: "was launched in the same hour", name: "has this card's name as its ticker",
};
const isReason = (r: unknown): r is TickReason => typeof r === "string" && Object.prototype.hasOwnProperty.call(TICK_WHY, r);
/// "a", "a and b", "a, b and c".
const list = (a: string[]): string => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a.at(-1)}`);
/// A same-ticker row's second line: the first link and how many more, what it is priced in when that differs, the sentence for its title.
export type TickView = { first: string; more: number; why: string[]; pair: PairSlot | null; title: string };
export function tickView(reasons: unknown, symbol: string, line: GroupLine): TickView | null {
  const r = (Array.isArray(reasons) ? reasons : []).filter(isReason);
  if (!r.length) return null;
  return {
    first: TICK_WHY[r[0]], more: r.length - 1, why: r.map((x) => TICK_WHY[x]), pair: line.pair?.state === "dif" ? line.pair : null,
    title: `Different name, same ticker ${symbol}. Linked because it ${list(r.map((x) => TICK_BECAUSE[x]))}. Spore does not know if the two are about the same thing.`,
  };
}
/// Why the second row is not marked OG. `createdAt` null: its launch was not seen, so its age is only the time since its first trade here.
export function whyNotOg(s: Pick<GroupSecond, "tag" | "why" | "rivalUsd"> & { createdAt?: number | null }): string | null {
  if (s.tag === "og" || s.tag === "old") return null;
  const at = finite(s.rivalUsd) ? dollars(s.rivalUsd) : null;
  switch (s.why) {
    case "young": return s.createdAt === null ? "first seen under an hour ago" : "under an hour old";
    case "small": return "under $25K in 24 h without its 3 biggest wallets";
    case "close": return at ? `close: another at ${at}` : "close: another trades nearly as much";
    case "lead": return at ? `close: the new coin is at ${at}` : "close: the new coin trades nearly as much";
    case "quiet": return "a quiet coin of this name had more volume";
    case "unknown": return "wallet spread not counted yet";
    default: return null;
  }
}
export const LEAD_WHY: Record<CardGroup["leadWhy"] | "min", string> = {
  real: "newest launch this hour with a $4K+ market cap, 12+ buyers and its 3 biggest wallets at most half its volume",
  kept: "it led with a $4K+ market cap and 12+ buyers, and stays while its cap is over $2.4K and its 3 biggest wallets make at most 60% of its volume",
  buyers: "of this hour's launches those with a $4K+ market cap and 5+ holders come first, then the one with the most buyers",
  min: "this hour's other launches rank first but are under your minimums",
};
export function detailLines(c: GroupCoin & { firstSeenAt?: number | null; createdAt?: number | null; knownSince?: number | null; first?: true }, lead: GroupCoin | null, o: { nowS: number; holders?: CoinHolders | null; extra?: DetailLine[]; second?: GroupSecond | null; shownFirst?: string | null }): DetailLine[] {
  const f = feeWords(c.fee), same = lead ? sameFee(c.fee, lead.fee) : null, out: DetailLine[] = [];
  const cmp = (s: boolean | null): string[] => (s === null || !lead ? [] : [s ? "same as the new coin" : "different from the new coin"]);
  const title = feeKind(c.fee) ? plain(c.fee!.title, 400) : "", says = plain(c.says, 60);
  out.push({ k: "Fee goes to", v: f.words, sub: [...cmp(same), ...(title ? [title] : [])] });
  if (says) out.push({ k: "Its post says", v: `“${says}”` });
  const mine = pairName(c.pair), moves = pairMint(c.pair) && !["USDC", "USDT"].includes(mine) ? [`its price and market cap move with ${mine}`] : [];
  out.push({ k: "Priced in", v: mine, sub: [...cmp(lead ? pairMint(c.pair) === pairMint(lead.pair) : null), ...moves] });
  const held = holdersText(o.holders), ten = top10Text(o.holders);
  if (held) out.push({ k: "Holders", v: held.replace(/ holders?$/, ""), sub: ten ? [ten.replace(/^top 10 hold/, "the 10 largest hold")] : [] });
  out.push(...(o.extra ?? []));
  if (finite(c.volume24hUsd)) out.push({ k: "24 h", v: c.volume24hUsd > 0 ? `${dollars(c.volume24hUsd)}${finite(c.buyers24h) ? ` from ${plural(c.buyers24h, "buyer")}` : ""}` : "no trades" });
  const p = pct(c.top3Pct);
  if (p !== null && c.volume24hUsd > 0) out.push({ k: "3 biggest wallets", v: `${p}% of volume` });
  const no = o.second ? whyNotOg(o.second) : null;
  if (no) out.push({ k: "Not marked OG", v: no });
  if (!finite(c.createdAt) && finite(c.knownSince) && o.nowS > 0) out.push({ k: "Age", v: knownAge(c.knownSince, o.nowS).text, sub: [`launch not seen; Spore has known this coin since ${day(c.knownSince)}`] });
  else if (!finite(c.createdAt) && finite(c.firstSeenAt)) out.push({ k: "Age", v: `${rowAge({ createdAt: null, firstSeenAt: c.firstSeenAt }, o.nowS).text.replace(/^seen /, "")}`, sub: ["launch not seen; counted from the first trade Spore stored"] });
  if (c.first === true) out.push({ k: null, v: "First launch of this name that Spore knows" });
  if (o.shownFirst) out.push({ k: "Shown first", v: o.shownFirst });
  return out;
}

// ---- the rows

/// The lead as the group compares it: its row's fee, and its 24 h figures from the group (absent: not known).
export function leadCoin(r: StoryShown, g: CardGroup): GroupCoin {
  const x = Object.prototype.hasOwnProperty.call(g.of, r.mint) ? g.of[r.mint] : null;
  const p = r.parent, pair = x ? x.pair : p && typeof p.mint === "string" ? { mint: p.mint, symbol: p.symbol ?? null, name: null, image: p.image ?? null } : null;
  return { mint: r.mint, pair: pair ?? null, fee: r.reward ?? null, volume24hUsd: x?.volume24hUsd ?? NaN, buyers24h: x?.buyers24h ?? null, top3Pct: x?.top3Pct ?? null, says: x?.says ?? null };
}
/// What the lead's second line and detail say.
export type LeadView = { coin: GroupCoin; line: GroupLine; detail: DetailLine[] };
export function leadView(r: StoryShown, g: CardGroup, nowS: number): LeadView {
  const coin = leadCoin(r, g);
  // the chain's two shares in plain words; an amber one is a chip on the row as everywhere, the ten largest are said once
  const shares = safetyChips(r.safety).filter((s) => !s.amber && !s.pending && (s.key === "dev" || top10Text(r.holders) === null))
    .map((s): DetailLine => ({ k: s.key === "dev" ? "Creator holds" : "10 largest hold", v: `${s.text.replace(/^(Dev|Top 10) /, "")} of the supply` }));
  // only where the group is more than this coin: alone, there is nothing it was chosen from
  const shownFirst = whole(g.n) > 1 ? LEAD_WHY[g.leads[0] === r.mint ? g.leadWhy : "min"] ?? null : null;
  return { coin, line: groupLine(coin, null), detail: detailLines({ ...coin, createdAt: r.createdAt ?? null, firstSeenAt: r.firstSeenAt ?? null }, null, { nowS, holders: r.holders, extra: shares, shownFirst }) };
}
/// One slim row, the second or one of the opened list. `tag`: the second row only. `name`: only when it is not the lead's name.
/// `tick`: a coin of another name with the lead's ticker (its links); `most`: its tag says "most traded" too. `old`: an older coin
/// of the card's ticker or name that traded since the launch (OG_WOKE; tag "old" on the second row and in the opened list).
/// `why` (STORY_CARDS=on, a story row of the opened list): the fact that links it to the card ("same post"); absent on every other row.
export type SlimView = { mint: string; symbol: string; name: string | null; image: string | null; age: string; ageTitle: string; tag: GroupTag | null; most: boolean; tick: TickView | null; old: OldFacts | null; buyers: string; mcap: string; vol: string; quiet: boolean; line: GroupLine; detail: DetailLine[]; why?: string };
export function slimView(x: GroupRow | GroupSecond | TickRow | OldRow | StoryRowG, lead: GroupCoin, leadName: string | null | undefined, nowS: number): SlimView {
  // a story row (STORY_CARDS): no tag of the group's own; its join said as a plain fact
  if ("tag" in x && x.tag === "story") { const { tag: _t, story: s, ...r } = x; const v = slimView(r, lead, leadName, nowS); const why = storyRuleText(s?.rule); return { ...v, why, detail: [{ k: "Linked by", v: why }, { k: null, v: "Spore does not know if the two are about the same thing" }, ...v.detail] }; }
  const old = "old" in x && isOld(x.old) ? x.old : null, known = !finite(x.createdAt) && old && finite(old.knownSince) ? old.knownSince : null;
  const tick = plain(x.symbol, 20), ag = known !== null ? knownAge(known, nowS) : rowAge({ createdAt: x.createdAt, firstSeenAt: x.firstSeenAt }, nowS), tag = "tag" in x ? x.tag : null;
  const reasons = "reasons" in x ? x.reasons : undefined, sym = tick ? `$${tick}` : short(x.mint);
  const at = bornAt({ createdAt: finite(x.createdAt) ? x.createdAt : null, firstSeenAt: finite(x.firstSeenAt) ? x.firstSeenAt : null, ...(old ? { old } : {}) }), pair = x.pair ?? null, fee = x.fee ?? null;
  const coin: GroupCoin = { mint: x.mint, pair, fee, volume24hUsd: x.volume24hUsd, buyers24h: x.buyers24h ?? null, top3Pct: x.top3Pct ?? null, says: x.says ?? null };
  const line = groupLine(coin, lead), tk = reasons !== undefined || tag === "tick" ? tickView(reasons, sym, line) : null;
  // the links as two lines of the panel: what they are, and what they do not say
  const extra: DetailLine[] = tk ? [{ k: "Same ticker", v: `${sym}, another name`, sub: tk.why }, { k: null, v: "Spore does not know if the two are about the same thing" }] : [];
  // an older coin: what it shares with the new coin; only the same name says nothing more is assumed
  if (old) extra.push({ k: "Linked by", v: OLD_MATCH[old.match] }, ...(old.match === "nn" ? [] : [{ k: null, v: "Spore does not know if the two are about the same thing" }]));
  return {
    mint: x.mint, symbol: sym, name: nameKey(x.name) !== nameKey(leadName) ? plain(x.name, 60) || null : null, image: typeof x.image === "string" && x.image ? x.image : null,
    age: ag.text.replace(/^seen /, ""), ageTitle: ag.title, tag, most: tag === "tick" && "most" in x && x.most === true, tick: tk, old,
    buyers: finite(x.buyers24h) ? count(x.buyers24h) : "—", mcap: finite(x.mcapUsd) && x.mcapUsd > 0 ? dollars(x.mcapUsd) : "—", vol: finite(x.volume24hUsd) ? dollars(x.volume24hUsd) : "—",
    quiet: tag === null && x.trading !== true && nowS - at > 3600, line,
    detail: detailLines({ ...coin, createdAt: x.createdAt, firstSeenAt: x.firstSeenAt, knownSince: known, first: x.first }, lead, { nowS, holders: finite(x.holders) ? { n: x.holders, top10Pct: null, ...(x.holdersApprox === true ? { approx: true } : {}) } : null, extra, second: tag ? (x as GroupSecond) : null }),
  };
}

// ---- the footer

/// "Show all 14", and after it what the closed card must not keep to itself: a coin with more volume than the rows drawn, how
/// many of the name launched this hour and by how many wallets, and whether pairs and fees differ. null when every coin of
/// the group is on the card already.
/// Another coin's volume is named from this much: under it the number says nothing.
export const TOP_MIN_USD = 5_000;
export type GroupFoot = { n: number; parts: { key: string; text: string; title: string }[] };
export function groupFoot(g: ShownGroup, lead: string, launch: NewCard["launch"]): GroupFoot | null {
  if (!groupMore(g)) return null;
  // named only with more volume than either coin shown: the server's `top` can have less than the lead
  // a same-ticker second row is of another name: its volume does not hide a bigger coin of this one
  const parts: GroupFoot["parts"] = [], on = Math.max((g.second?.tag !== "tick" && g.second?.tag !== "old" ? g.second?.volume24hUsd : 0) ?? 0, Object.prototype.hasOwnProperty.call(g.of, lead) ? g.of[lead].volume24hUsd : 0);
  // a coin the reader's minimums took off the top counts here too (`spare`)
  const t = [g.top, ...(g.spare ?? [])].filter((x): x is NonNullable<CardGroup["top"]> => !!x && x.mint !== lead && x.mint !== g.second?.mint && x.volume24hUsd >= TOP_MIN_USD && x.volume24hUsd > on).sort((a, b) => b.volume24hUsd - a.volume24hUsd)[0];
  if (t) {
    const few = fewText(t.top3Pct), who = finite(t.buyers24h) && t.buyers24h < 20 ? `: ${plural(t.buyers24h, "buyer")}` : few ? `, ${few}` : "";
    parts.push({ key: "top", text: `most volume ${dollars(t.volume24hUsd)}${who}${t.live === false ? ", quiet now" : ""}`, title: "Another coin of this name had more volume in 24 h than the coins shown" });
  }
  const w = whole(launch?.wallets), k = whole(launch?.coins);
  if (k >= GROUP_LAUNCH_MIN && w > 0) parts.push({ key: "launch", text: `${count(k)} launched this hour by ${plural(w, "wallet")}`, title: "Every launch of this name in the last hour, listed here or not, and the different wallets behind them" });
  if (g.pairsDiffer === true) parts.push({ key: "pairs", text: "pairs differ", title: "The coins of this name are not all priced in the same token" });
  if (g.feesDiffer === true) parts.push({ key: "fees", text: "fees differ", title: "The creator fees of the coins of this name do not all go to the same place" });
  return { n: whole(g.n) + whole(g.tickN) + whole(g.oldN) + whole(g.storyN), parts };
}

// ---- the opened list (GET /api/new/group/:key)

/// `late`: coins the last read had and the rows on screen have not (the list was in use). `tick`: the same-ticker rows (SAME_TICKER=on).
/// `old`: the older coins of the card's ticker or name (OG_WOKE=on).
/// `story`: the story's earlier coins (STORY_CARDS=on).
export type Opened = { rows: GroupRow[]; cut: boolean; late?: string[]; tick?: TickRow[]; tickCut?: boolean; old?: OldRow[]; story?: StoryRowG[] };
const goodStory = (a: unknown): StoryRowG[] => goodRows(a).filter((r) => (r as StoryRowG).tag === "story" && !!(r as StoryRowG).story && typeof (r as StoryRowG).story === "object") as StoryRowG[];
const goodOld = (a: unknown): OldRow[] => goodRows(a).filter((r) => (r as OldRow).tag === "old" && isOld((r as OldRow).old)) as OldRow[];
const goodTicks = (a: unknown): TickRow[] => goodRows(a).filter((r) => Array.isArray((r as TickRow).reasons) && (r as TickRow).reasons.some(isReason)) as TickRow[];
const goodRows = (a: unknown): GroupRow[] => {
  const on = new Set<string>();
  return (Array.isArray(a) ? (a as GroupRow[]) : []).filter((r) => r && typeof r.mint === "string" && !on.has(r.mint) && !!on.add(r.mint));
};
const born = (r: GroupRow): number => r.createdAt ?? r.firstSeenAt ?? 0;
/// The read's rows with the server's own first coin and second row (`also`) put in at their place in its order. The page knows
/// which of them the card shows: with the list in use, or under the reader's minimums, it can be neither.
function allRows(read: NewGroup): GroupRow[] {
  const at = whole(read?.asOf), out = goodRows(read?.rows), on = new Set(out.map((r) => r.mint));
  const tier = (r: GroupRow) => (born(r) > at - 3600 && r.buyers24h !== 0 ? 0 : r.trading ? 1 : 2);
  const cmp = (a: GroupRow, b: GroupRow) => tier(a) - tier(b) || (tier(a) === 0 ? born(b) - born(a) : (broad(b) ?? -1) - (broad(a) ?? -1) || b.volume24hUsd - a.volume24hUsd);
  for (const x of goodRows(read?.also)) {
    if (on.has(x.mint)) continue;
    const i = out.findIndex((r) => cmp(x, r) < 0);
    out.splice(i < 0 ? out.length : i, 0, x);
  }
  return out;
}
/// A read laid over the opened rows. `hold` (the list is in use): the rows stay, in place, and take the read's figures; what is
/// new in the read waits, one it no longer has keeps its last figures.
export function mergeOpened(read: NewGroup, was: Opened | null, hold: boolean): Opened {
  const rows = allRows(read), cut = read?.cut === true, tick = read && Array.isArray(read.tick) ? { tick: goodTicks(read.tick), tickCut: read.tickCut === true } : {};
  const old = read && Array.isArray(read.old) ? { old: goodOld(read.old) } : {};
  const story = read && Array.isArray(read.story) ? { story: goodStory(read.story) } : {};
  if (!was || !hold) return { rows, cut, ...tick, ...old, ...story };
  const by = new Map(rows.map((r) => [r.mint, r] as const)), here = new Set(was.rows.map((r) => r.mint)), late = rows.filter((r) => !here.has(r.mint)).map((r) => r.mint);
  // the same-ticker rows stay too, in place, and take the read's figures; a new one waits
  const tb = new Map((tick.tick ?? []).map((r) => [r.mint, r] as const)), held = was.tick ? { tick: was.tick.map((r) => tb.get(r.mint) ?? r), tickCut: tick.tickCut ?? was.tickCut === true } : tick;
  // the older rows the same way
  const ob = new Map((old.old ?? []).map((r) => [r.mint, r] as const)), oheld = was.old ? { old: was.old.map((r) => ob.get(r.mint) ?? r) } : old;
  // and the story rows
  const sb = new Map((story.story ?? []).map((r) => [r.mint, r] as const)), sheld = was.story ? { story: was.story.map((r) => sb.get(r.mint) ?? r) } : story;
  return { rows: was.rows.map((r) => by.get(r.mint) ?? r), cut, ...(late.length ? { late } : {}), ...held, ...oheld, ...sheld };
}
/// The opened list as the page draws it: the read's rows without the two the card shows, before them any `spare` the read has no row
/// for (it was made beside another lead), then how many coins of the group have no row.
/// `old` (OG_WOKE=on): the card's older coins of its ticker or name, under their own line, each with its tag; `skip`: mints the card
/// already draws elsewhere (its older coins of the name, OG_TAG), left out.
export type OpenedTick = { rows: SlimView[]; head: string; end: string | null };
export function openedView(o: Opened, g: ShownGroup, lead: StoryShown, nowS: number, skip?: ReadonlySet<string>): { rows: SlimView[]; head: string; end: string | null; tick: OpenedTick | null; old: OpenedTick | null; story?: OpenedTick | null } {
  const me = leadCoin(lead, g), on = new Set([lead.mint, g.second?.mint]);
  // the older coins first in `on`: the server leaves them out of the rows and the same-ticker part already
  const ol = (o.old ?? []).filter((r) => !skip?.has(r.mint) && !on.has(r.mint) && !!on.add(r.mint));
  const olds: OpenedTick | null = ol.length ? { rows: ol.map((r) => slimView(r, me, lead.name, nowS)), head: `Older, same ticker or name · ${count(ol.length)}`, end: null } : null;
  const read = new Set(o.rows.map((r) => r.mint)), out = [...(g.spare ?? []).filter((r) => !read.has(r.mint)), ...o.rows].filter((r) => !on.has(r.mint) && !!on.add(r.mint));
  // the same-ticker coins after the name's, under their own line; the one the card draws is not repeated
  const tk = g.tickOff ? [] : (o.tick ?? []).filter((r) => !on.has(r.mint) && !!on.add(r.mint)), tickN = Math.max(tk.length, whole(g.tickN) - (g.second?.tag === "tick" ? 1 : 0));
  const tick: OpenedTick | null = tk.length ? { rows: tk.map((r) => slimView(r, me, lead.name, nowS)), head: `Same ticker, other names · ${count(tickN)}`, end: tickN > tk.length ? `${count(tickN - tk.length)} more, less traded` : null } : null;
  // those that wait for the list to be out of use are said apart: the reason the others have no row is not theirs
  const left = Math.max(0, whole(g.n) - 1 - (g.second && g.second.tag !== "tick" && g.second.tag !== "old" ? 1 : 0) - out.length), late = Math.min(left, (o.late ?? []).filter((m) => !on.has(m)).length), rest = left - late, hour = whole(g.hourN), old = whole(g.olderN);
  const head = [hour > 0 && `${count(hour)} this hour`, old > 0 && `${count(old)} older`].filter(Boolean).join(" · ");
  // the server's same-ticker part failed while the card counts its coins: said, so "Show all N" adds up
  const lost = !g.tickOff && o.tick === undefined ? Math.max(0, whole(g.tickN) - (g.second?.tag === "tick" ? 1 : 0)) : 0;
  // STORY_CARDS: the story's earlier coins last, under their own line; a coin drawn anywhere above is not repeated
  const sr = (o.story ?? []).filter((r) => !skip?.has(r.mint) && !on.has(r.mint) && !!on.add(r.mint));
  // the card's foot counted `storyN`: rows the read did not bring (a fault, or the story moved since) are said, so it adds up
  const sLost = Math.max(0, whole(g.storyN) - sr.length);
  const story = sr.length ? { story: { rows: sr.map((r) => slimView(r, me, lead.name, nowS)), head: `Same story, other names · ${count(sr.length)}`, end: sLost > 0 ? `${count(sLost)} more of this story not loaded` : null } } : {};
  return { ...story, tick, old: olds, rows: out.map((r) => slimView(r, me, lead.name, nowS)), head, end: [late > 0 && `${count(late)} new since you opened this`, rest > 0 && (o.cut ? `${count(rest)} more, less traded` : `${count(rest)} more: no buyers this hour, or under $5K in 24 h`), lost > 0 && `${count(lost)} with the same ticker not loaded`].filter(Boolean).join(" · ") || null };
}
export const OPENED_TEXT = "This hour's launches with a buyer come first, newest on top. Then the older coins: those that trade now beyond their 3 biggest wallets, then the rest, each by 24 h volume without those wallets. The figures are for 24 h.";
export const OLD_OPENED_TEXT = "Older coins, launched a day or more before the new coin, whose ticker or name is the new coin's ticker or name, priced in the same token, that traded in the half hour before it launched or since. Most bought since the launch first. Spore does not know if they are about the same thing.";
export const TICK_OPENED_TEXT = "Coins of another name with this card's ticker that share its post, picture or launch wallet, or that launched on its pair in the same hour or with a ticker rarely used before, or whose ticker is this card's name. Spore does not know if they are about the same thing.";
export const STORY_OPENED_TEXT = "Earlier coins linked to this card by the same post, a post quoting it, the same link, mint or logo, oldest first. Spore does not know if they are about the same thing.";
export const GROUP_FAIL = "Could not load the other coins";
/// An opened list is read again with the list's own reads, at most this often.
export const OPENED_GAP_MS = 15_000;
