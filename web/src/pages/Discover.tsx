// Discover: what is being bought right now (Trending, GET /api/stories), what just launched (New, GET /api/new), or the two
// side by side (Both, from 1120 px of width), in the calm style of the Portfolio page (the owner's third sketch, Dec 13).
// A switch in the header chooses (`?view=`, kept in this browser; lib/discover-new.ts). A list that is not shown is not read.
// ONE LIST, ONE STYLE: every coin, in a story or not, is the same coin row (CoinRow), and stories and single coins are
// ranked together on one list (a newer server ranks them itself, `rank`: buyers over the chosen timeframe, passing
// stories of the story gate first; lib/discover.ts oneList keeps that order, or ranks an older server's by buyers).
// Every coin the server lists is reachable: the first 20 entries, then "Show 20 more" with what waits behind it
// counted ("12 more stories · 40 more coins"), and under the list the coins the server never grouped (past its cap).
// - ONE CARD for everything (owner's design, Dec 4), in both lists and the dust: a story and a coin alone are the same
//   block, a header, then its rows; they differ only in size (a coin alone holds one row). The header: the line
//   ("Subject: what happened", components/DiscoverLine.tsx SubjectLineBlock: a model's summary of the starting post, the
//   poster's own words one tap away), under it one line of facts (FactsLine: how old, whose post, the deployer, the kind,
//   "AI" when a model wrote the line), on the right the buyers of the last 5 minutes (or over the timeframe) with
//   "Chart ›", and in Trending alone the story's last 3 hours as a small shape, which opens the same chart.
// - A story's rows are sorted by market cap (a toggle in the bar sorts them by volume over the timeframe; kept in this
//   browser); the top row, the story's runner, carries a thin accent mark. Three rows show; the rest wait behind
//   "+N more coins", which opens in place. A New card's rows, like the New cards, are newest launch first.
// - A coin alone (a one-coin card, or a loose coin) has the same header: its line at the same size (lib/discover.ts
//   soloCardLine; "<Name>: No story yet" when there is nothing to say; a New coin says when and by whom it was launched),
//   its source ("From @x's post", "From its description", the deployer; soloOrigin), its own buyers of the last 5 minutes
//   when its card has no attention record (coinFive), then its one row (the deployer not said again there).
// - Every row: its picture (56 px, a rounded square: coins are told apart by it), ticker, name and age, then where its
//   creator fee goes (RewardChip: a click or tap says what that means), its holders, the share of the ten largest and who
//   launched it; its numbers: buyers with a small bought / sold bar under them, market cap and its change, volume, and in
//   Trending alone on a wide screen liquidity and txns. A fact the server does not send is not drawn, and never guessed.
// - New (NewList): coins of the last hour over two minimums the reader sets (market cap, holders). A card that joins
//   slides in with a lime edge and a "new" pill for a minute; while the list is in use or scrolled past its top it waits
//   behind "Show 2 new" instead; one that falls under a minimum is dimmed and goes once the list is idle.
// - Same-name coins on one New card (a server with GROUP_ROWS=on sends `group`; a card without one is drawn as above): the
//   card is its lead, the one big row with the one Buy, whose second line says in icons where the fee goes and what the coin
//   is priced in; under it at most one slim row, the most traded other coin of the name, and "Show all N", which reads the
//   others (GET /api/new/group/:key) and opens them in place (lib/discover-group.ts, components/DiscoverGroup.tsx).
// - "N hidden as bot dust · Show": coins left out of the list (a market cap over 100 times the liquidity, or under $5
//   bought a buyer), each with a "Paper cap" or "Tiny buys" chip once shown. A dust coin of a story's name is folded
//   under that story's coin by the server, its copy line saying "paper cap" or "tiny buys".
// - When the server's narrative tagger is paused (`tagging.paused`), the status line says so: "Story reading is paused
//   (billing); new coins show without a story".
// A title or line is written by a language model: untrusted, drawn as React text, never as markup or in an address. A
// post is what the coins link, picked by their creators and unchecked: the page says who posted and when, never why a
// coin is bought or what it will do.
// Every Trending number follows the timeframe switch (1m / 5m / 30m / 1h, the `tf=` of the read, kept in this browser):
// each window lists the coins bought in it. New's numbers are the last 5 minutes. The sparkline is the last hour.
// Buy shows its amount ("Buy 0.5 SOL"): the first of the trade settings' buy presets (edited in Trade settings, "Edit"
// in the bar), and Buy runs the same instant trade as the map and the coin page (components/useInstantTrade.ts: the
// reader's Trade-with choice signs, a locked trading wallet is asked to unlock, a failed check opens the ticket); with
// instant trades off or no wallet it opens the ticket with the amount filled in. No other signing path.
// Live numbers: the SSE "trade" of the coins on screen moves their price, market cap (flashing once), change and
// sparkline between reads (lib/discover.ts liveMerge); a list is read every 10 s while the tab is visible. Nothing
// moves while a list is in use (a mouse over it, a tap or scroll on it in the last 5 s, or keyboard focus in it):
// stories and rows keep their places and take fresh numbers, a new one is added at the end and one that left stays,
// dimmed ("Moved to another story" when it is listed elsewhere now); the ranking comes back once the page is idle
// (storiesView, oneList). Under an open ticket, or while a Buy is under way, no read is applied.
// Every class here starts with "dsc-" (components/dsc.css; discover.css belongs to the Coins page).
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type Dispatch, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode, type SetStateAction } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useConnection } from "@solana/wallet-adapter-react";
import { ApiError, api, errorMessage, pumpUrl, type Coin, type CoinSpark, type NewCoins, type NewGroup, type Stories, type Tf } from "../lib/api";
import {
  AGO_TICK_MS, ALERT_TITLE, COPIES_TITLE, DISCOVER_POLL_MS, DUST_NOTE, FOOT_NOTE, GRAD_TITLE, LEFT_PILL, LIQ_TITLE, MINT_PREFIX_TITLE, MODEL_NOTE, REGROUPED_PILL, REGROUPED_TITLE,
  ROW_SORTS, ROW_SORT_KEY, RUNNER_TITLE, TFS, TF_KEY, TF_TITLE, THIN_TEXT, THIN_TITLE, TOUCH_HOLD_MS, PAGE_ENTRIES,
  buyLabel, buyersCell, cardTotals, carryLiveStories, chgText, coinSparkLabel, coinSparkPath, copiesOf, copyFacts, dustLine, emptyTrending, entryKind,
  listStatus, liveStories, mintPrefix, moreCoins, moreCounts, nameIfDiffers, narrativesOn, normSym, oneList, pageEntries, pairMix, pairView, parseRowSort, parseTf, pausedLine, prefsUrl, readPref, repeatedSyms, rowAge, safetyChips,
  alsoAboutView, besideOrigin, coinFive, earlierView, closeShrunk, cueShown, originHasDeployer, originParts, showMore, shownStories, soloCardLine, soloOrigin, sparkGeo, storiesView, storyHeader, storyMints, storySplit, subjectLine, tfTotals, tfWords, tradesByMint, txns, ungroupedLine, updatesView, rowTitle, urlPrefs, waveLeadView, waveSubsText, writePref, type WaveLeadView,
  type LiveTrade, type OneEntry, type OneOrder, type OriginPart, type RowSort, type StoriesView, type StoryShown, type SubjectLine,
} from "../lib/discover";
import {
  BOTH_MEDIA, LAUNCH_AGE_TITLE, MIN_HOLDERS_KEY, MIN_MCAP_KEY, NEW_OFF, NEW_OFF_TEXT, ROW_LOGO_PX, TOP10_TITLE, VIEW_KEY, VIEW_SUB,
  HIDDEN_TITLE, OLDER_MORE_TITLE, WHY_TITLE, bsBar, hiddenByFilters, copyWords, drawnRows, emptyNew, hiddenText, holdersText, holdersTitle, liveNew, logoSrc, mergeNew, nameKey, newCount, newEntry, newMints, parseMinHolders, parseMinMcap, parseView, setMinNew, showNew, takeNew, top10Once, trendCount, urlView, viewFor, viewItems,
  type DscView, type NewEntry, type NewMin, type NewView, type OlderRow, type StoryLines,
} from "../lib/discover-new";
import { GROUP_FAIL, OPENED_GAP_MS, groupFoot, leadView, mergeOpened, openedView, slimView, type LeadView, type Opened } from "../lib/discover-group";
import { count, plural, short, usd } from "../lib/format";
import { chartKeyOf, glance } from "../lib/story-attention";
import StoryChart from "../components/StoryChart";
import { AlsoAbout, CuePill, EarlierLine, FactsLine, KindTag, RewardChip, RowTags, SubjectLineBlock, UpdatesLine } from "../components/DiscoverLine";
import { GroupFooter, GroupLineButton, PairBadge, SlimRow } from "../components/DiscoverGroup";
import { NARRATIVE_FOOT } from "../lib/narrative";
import { useEvents } from "../lib/events";
import { throttled, trendingWants } from "../lib/post-push";
import { useMediaQuery, useStats, useTick } from "../lib/hooks";
import type { InstantSpec } from "../lib/instant-trade";
import { blockText, hardBlock, loadTradeRoute, type TradeBlock } from "../lib/trade-route";
import { openTradeSettings } from "../lib/trader";
import { ErrorBox, Logo, Skeleton, nameOf, sym } from "../components/Bits";
import QuickTrade from "../components/QuickTrade";
import { useToast } from "../components/Toast";
import { useInstantTrade, type Opening } from "../components/useInstantTrade";
import { useWakeAlertSwitch } from "../components/WakeAlerts";
import type { Side } from "../lib/pump";
import { FiltersButton, FiltersPanel, useListFilters } from "../components/DiscoverFilters";
import { activeCount, applySame, filterEntries, hiddenLine, rowWhy, rowsFiltered } from "../lib/discover-filters";
import "../components/primitives.css";
import "../components/dsc.css";

const coinLink = (mint: string) => `/c/${encodeURIComponent(mint)}`;
const nowS = () => Math.floor(Date.now() / 1000);
const store = () => (typeof window === "undefined" ? null : window.localStorage);
/// Trades of the coins on screen are applied in batches: one render per LIVE_FLUSH_MS however busy the stream is, and
/// at most LIVE_QUEUE_MAX waiting (the oldest go first; the next read covers them).
const LIVE_FLUSH_MS = 250;
const LIVE_QUEUE_MAX = 500;

/// What a Buy button needs from the page: `instant` trades the amount at once (useInstantTrade), otherwise Buy opens
/// the ticket with it filled in.
type TradeCtl = {
  opening: Opening; blocked: Record<string, { short: string; body: string }>; instant: boolean; sol: number;
  onInstant: (mint: string, spec: InstantSpec, label: string) => void; onTrade: (mint: string, amount: string) => void;
};

function Buy({ mint, label, t }: { mint: string; label: string; t: TradeCtl }) {
  const why = t.blocked[mint];
  if (why) return <span className="dsc-why" title={why.body}><span>{why.short}</span><span className="dsc-vh"> · </span><a href={pumpUrl(mint)} target="_blank" rel="noreferrer">pump.fun ↗</a></span>;
  const busy = t.opening?.mint === mint && t.opening.side === "buy";
  const text = buyLabel(t.sol);
  const press = () => (t.instant ? t.onInstant(mint, { side: "buy", sol: t.sol }, label) : t.onTrade(mint, String(t.sol)));
  return (
    <button type="button" className={`btn sm ghost dsc-buy ${busy ? "is-busy" : ""}`} disabled={!!t.opening} aria-busy={busy} aria-label={`${text} of ${label}`}
      title={t.instant ? `${text} of ${label} at once. The amount is set in Trade settings (Edit, above).` : `Open the trade for ${label} with ${t.sol} SOL filled in`} onClick={press}>{text}</button>
  );
}

/// The price over the last hour, one point per 2 minutes; green when the last close is at or above the first.
function PriceSpark({ s }: { s: CoinSpark | undefined }) {
  const W = 80, H = 24;
  const g = coinSparkPath(s?.p, W, H);
  return (
    <svg className={`dsc-cspark ${g.tone}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={coinSparkLabel(g)}>
      {g.d && <path d={g.d} vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}

/// How a list is laid out: "wide" Trending alone (liquidity, txns and the attention shape), "new" New alone, "two" either
/// list in Both (no sparkline, no attention shape). Both lists of Both share every track, so their columns line up.
type Layout = "wide" | "new" | "two";

/// One coin, shared by every list: one line of 72 px, its picture (56 px, a rounded square) beside two lines of text
/// (ticker, name and age; then reward, holders, top 10, who launched it), its sparkline, its numbers and Buy; in a
/// phone-width list the numbers and Buy go on a line of their own under the picture (dsc.css container queries).
/// `dup`: another row of the list has this ticker, so the start of the mint tells them apart; `runner`: the top row of a
/// story (a thin accent mark; `runnerTitle` says by what); `noDep`: the header already names the deployer.
/// `isNew`: an older coin of this name stands under it, so the row says it is the new one (both can be $TA).
/// `lead`: the top coin of a grouped New card. Its second line is the card's whole width: the fee and the pair as icons (a
/// button that says them in full, with what the reward chip, the pair and the top 10 say on another row), then the holders.
function CoinRow({ c, t, tf, now, dup, runner, noDep, lay, under, isNew, lead }: { lead?: LeadView; isNew?: boolean; under?: boolean; c: StoryShown & { below?: string; filtered?: boolean }; t: TradeCtl; tf: Tf; now: number; dup?: boolean; runner?: string; noDep?: boolean; lay: Layout }) {
  const ch = chgText(c.tf?.chg), x = txns(c.tf), by = buyersCell(c.tf, tf), ag = rowAge(c, now), nm = nameIfDiffers(c), pair = lead ? null : pairView(c);
  const held = holdersText(c.holders), bar = bsBar(c.tf, tfWords(tf));
  // the ten largest holders are said once; an amber chip always stays (top10Once)
  const { chips: safe, text: top10 } = top10Once(safetyChips(c.safety), c.holders);
  // a row with a state or a chip of its own may grow past 72 px in a narrow list instead of hiding it
  const more = c.left || c.below || c.reason || copiesOf(c).length > 0 || safe.length > 0;
  // a holder-rewards coin's creator is a program account, not a person: never "by ..."
  const dep = noDep || c.reward?.kind === "holders";
  const href = coinLink(c.mint);
  // the list's minimums say "below ..."; any other reason is the reader's own filters (lib/discover-filters.ts rowWhy)
  const byFilters = c.filtered || (!!c.below && !c.below.startsWith("below "));
  const belowPill = c.below && <span className="dsc-pill sm st-left" title={byFilters ? (c.filtered ? "Left out by your filters; shown dimmed because other coins of this story pass them" : "Left out by your filters") : under ? "Under the list's minimum (Filters)" : "It fell under the list's minimum (Filters); the row goes once the list is idle"}>{c.below}</span>;
  return (
    <li className={`dsc-coin${lead ? " dsc-lead" : ""}${c.left || c.below ? " left" : ""}${runner ? " runner" : ""}${more ? " more" : ""}`} title={rowTitle(c) || undefined}>
      {/* the picture is the same link as the ticker beside it, so it is not a second tab stop */}
      <Link to={href} className="dsc-lg" tabIndex={-1} aria-hidden="true"><Logo src={logoSrc(c.image)} label={c.symbol} size={ROW_LOGO_PX} style={{ borderRadius: 12 }} />{lead && <PairBadge p={lead.line.badge} size={18} />}</Link>
      <div className="dsc-id">
        <Link to={href} className="dsc-l1" title={nameOf(c)}>
          {runner && <span className="dsc-vh">{runner}: </span>}
          <b>{sym(c)}</b>
          {dup && <span className="dsc-mintp" title={MINT_PREFIX_TITLE}>{mintPrefix(c.mint)}</span>}
          {nm && <span className="dsc-coin-nm">{nm}</span>}
          {c.graduated === true && <i className="dsc-tag" title={GRAD_TITLE}>grad</i>}
          {isNew && <i className="dsc-tag is-new" title="Launched in the last hour. The older coin with this name is below.">new</i>}
          {/* the pair ("in $ZEC", what the coin is priced in) is plain text: it sits inside the row's link */}
          {pair && <span className="dsc-pair" title={pair.title}><Logo src={pair.image} label={pair.tick} size={12} /><span className="dsc-pair-t"><span className="dsc-vh">priced </span>{pair.text}</span></span>}
          <span className="dsc-age" title={ag.text.startsWith("seen ") ? `${ag.text}. ${ag.title}` : ag.title}>{ag.text.startsWith("seen ") ? <><span className="dsc-age-w">seen </span>{ag.text.slice(5)}</> : ag.text}</span>
        </Link>
        {!lead && <div className="dsc-l2">
          {/* the reward and the holders keep the line's start together: a long reward is cut so the holders still fit */}
          <span className="dsc-l2a">
            <RewardChip r={c.reward} />
            {held && <span className="dsc-held" title={holdersTitle(c.holders)}>{held}</span>}
          </span>
          {top10 && <span className="dsc-top10" title={TOP10_TITLE}>{top10}</span>}
          {belowPill}
          <RowTags r={c} noDep={dep} />
          {safe.map((s) => <span key={s.key} className={`dsc-chip${s.amber ? " amber" : ""}${s.pending ? " pending" : ""}`} title={s.title}>{s.text}</span>)}
        </div>}
      </div>
      {lead && (
        <div className="dsc-g-l2">
          <GroupLineButton line={lead.line} name={sym(c)} what="the new coin" detail={lead.detail} />
          {held && <span className="dsc-held" title={holdersTitle(c.holders)}>{held}</span>}
          {belowPill}
          <RowTags r={c} noDep={dep} />
          {safe.filter((s) => s.amber).map((s) => <span key={s.key} className="dsc-chip amber" title={s.title}>{s.text}</span>)}
        </div>
      )}
      {lay !== "two" && <span className="dsc-chart"><PriceSpark s={c.spark} /></span>}
      {/* Buyers first: it is what the list is ranked by. The bar under it: wallets that bought against wallets that sold,
          said in words in its title and to a screen reader */}
      <span className="dsc-num n1" title={by.title}>
        <span className="dsc-k">Buyers</span><span className="dsc-v">{by.n}</span>
        {bar && <span className="dsc-bar2" title={bar.title}><i style={{ width: `${bar.pct}%` }} /><span className="dsc-vh"> {bar.title}</span></span>}
      </span>
      <span className="dsc-num n2" title={`Market cap; change over ${tfWords(tf)}`}>
        <span className="dsc-k">Mcap</span>
        {/* the key restarts the flash on each moving trade; a read without one remounts it plain */}
        <span key={c.flash?.n ?? 0} className={`dsc-v${c.flash ? ` dsc-flash ${c.flash.dir}` : ""}`}>{usd(c.mcapUsd)}</span>
        <span className="dsc-sub2">
          {c.existing !== true && c.tf && c.tf.chg === null ? <span className="flat" title={`Launched within ${tfWords(tf)}: no price to compare with yet`}>new</span> : <span className={ch.tone}>{ch.text}</span>}
          {c.thin === true && <><span className="dsc-dot" aria-hidden="true"> · </span><span className="dsc-thin" title={THIN_TITLE}>{THIN_TEXT}<span className="dsc-vh">: market cap over 100 times the liquidity</span></span></>}
        </span>
      </span>
      {lay === "wide" && <span className="dsc-num lq" title={LIQ_TITLE}><span className="dsc-k">Liquidity</span><span className="dsc-v">{usd(c.liqUsd)}</span></span>}
      <span className="dsc-num n3" title={`Volume over ${tfWords(tf)}`}><span className="dsc-k">Volume</span><span className="dsc-v">{c.tf ? usd(c.tf.volUsd) : "—"}</span></span>
      {/* buys and sells on one line, each with a letter and the word for screen readers: never told apart by colour alone */}
      {lay === "wide" && (
        <span className="dsc-num lq" title={`Trades over ${tfWords(tf)}: buys (B) and sells (S)`}>
          <span className="dsc-k">Txns</span><span className="dsc-v">{x.total}</span>
          <span className="dsc-sub2 dsc-bs">
            <span className="up"><span aria-hidden="true">B </span>{x.buys}<span className="dsc-vh"> buys</span></span>
            <span className="down"><span aria-hidden="true">S </span>{x.sells}<span className="dsc-vh"> sells</span></span>
          </span>
        </span>
      )}
      <span className="dsc-act"><Buy mint={c.mint} label={sym(c)} t={t} /></span>
    </li>
  );
}

/// An older coin of a New card's name: one slim line under the new coin, in the same columns. The whole line opens the
/// coin's page; it has no Buy of its own, so the one on the card is always the new coin's.
function OlderCoinRow({ x, lay }: { x: OlderRow; lay: Layout }) {
  return (
    <li className={`dsc-old t-${x.tag}${x.quiet ? " quiet" : ""}`}>
      <Link to={coinLink(x.mint)} title={x.title}>
        <span className="dsc-old-lg" aria-hidden="true"><Logo src={x.image} label={x.symbol} size={26} style={{ borderRadius: 7 }} /></span>
        <span className="dsc-old-id">
          <em className="dsc-old-tag">{x.label}</em>
          <b>{x.symbol}</b>
          {x.name && <span className="dsc-coin-nm">{x.name}</span>}
          {x.age && <span className="dsc-old-age">{x.age}<span className="w"> old</span></span>}
          {x.quiet && <span className="dsc-old-age">quiet</span>}
        </span>
        {lay !== "two" && <span className="dsc-chart" />}
        <span className="dsc-old-sp" />
        <span className="dsc-old-n"><span className="dsc-vh">Market cap </span>{x.mcap}</span>
        <span className="dsc-old-n v"><span className="dsc-vh">Volume </span>{x.vol}<small> 24h</small></span>
        <span className="dsc-old-go"><span className="w">View </span>›</span>
      </Link>
    </li>
  );
}

/// The column names over the cards (the cells carry their own names for screen readers and narrow lists).
function Cols({ lay, tf }: { lay: Layout; tf: Tf }) {
  const over = `Over ${tfWords(tf)}`;
  return (
    <div className="dsc-cols" aria-hidden="true">
      <span className="dsc-cn">Coin</span>
      {lay !== "two" && <span className="dsc-chart">Last hour</span>}
      <span title={over}>Buyers</span><span>Mcap</span>
      {lay === "wide" && <span className="lq">Liquidity</span>}
      <span title={over}>Volume</span>
      {lay === "wide" && <span className="lq" title={over}>Txns</span>}
      <span />
    </div>
  );
}
/// The table every list is drawn in: one card holding the column names and the entries.
const Table = ({ lay, tf, children }: { lay: Layout; tf: Tf; children: ReactNode }) => (
  <div className={`dsc-card dsc-tb k-${lay}`}><div className="dsc-coins"><Cols lay={lay} tf={tf} /><ul className="dsc-one">{children}</ul></div></div>
);

/// `kindNews`: the server's KIND_NEWS=on (StoriesView.kindNews): "News" from a headline's `line.news` alone (entryKind)
type RowOpts = { t: TradeCtl; tf: Tf; now: number; dups: ReadonlySet<string>; sort: RowSort; kindNews?: boolean; lay: Layout };
/// One coin row and, under it, the coins folded into it (same ticker and image, or a dust coin of the story's name),
/// one line each. A plain row: the story is said once, in its card's header. `runner`: the story's top row; `noDep`:
/// the header's source line already names its deployer (a coin alone).
function RowAndCopies({ r, o, runner, noDep, isNew, lead }: { lead?: LeadView; r: StoryShown; o: RowOpts; runner?: boolean; noDep?: boolean; isNew?: boolean }) {
  return (
    <>
      <CoinRow c={r} t={o.t} tf={o.tf} now={o.now} dup={o.dups.has(normSym(r.symbol))} runner={runner ? RUNNER_TITLE[o.sort] : undefined} noDep={noDep} lay={o.lay} isNew={isNew} lead={lead} />
      {copiesOf(r).map((k) => (
        <li key={k.mint} className="dsc-copyrow" title={COPIES_TITLE}>
          <span className="dsc-vh">Same ticker and image: </span>
          <Link className="dsc-copy-mint" to={coinLink(k.mint)}>{short(k.mint)}</Link>
          <span className="dsc-copy-facts">{copyFacts(k, o.now, o.tf)}</span>
        </li>
      ))}
    </>
  );
}

/// The header sparkline's drawing box (CSS stretches it).
const SPARK_W = 128, SPARK_H = 32;

/// What "Chart ›" does on a card: opens the story's own chart in place (`onChart`), or, for a coin whose story has no
/// recorded series (a New coin, a coin alone), goes to the coin's page, which has its price chart (`href`).
type ChartCtl = { open: boolean; id: string; onChart: () => void } | { href: string };

/// The attention figure at a header's right: a number, big (the buyers of the last 5 minutes of a story with an
/// attention record, a coin alone's own buyers of the last 5 minutes, or the buyers over the timeframe), what it counts
/// under it, and "Chart ›". In Trending alone the story's last 3 hours stand beside it as a small shape, which is itself
/// the control (the owner, Dec 4: "there is a chart" is said by the shape); the words come back where it is not drawn.
function HeadAtt({ num, label, title, sp, chart }: { num: string; label: string; title: string; sp: ReturnType<typeof sparkGeo>; chart: ChartCtl | null }) {
  const own = chart && "id" in chart ? chart : null;
  const shape = sp && (
    <>
      <svg viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none" aria-hidden="true"><path className="a" d={sp.area} /><path className="l" d={sp.line} vectorEffect="non-scaling-stroke" /></svg>
      <span aria-hidden="true"><em>3 h ago</em><em>{own ? (own.open ? "hide chart" : "chart ›") : "now"}</em></span>
    </>
  );
  return (
    <>
      <div className="dsc-hx-num" title={title}>
        <b>{num}</b><span>{label}</span>
        {own
          ? <button type="button" className={`linkish dsc-link dsc-hx-chart${shape ? " narrow" : ""}`} aria-expanded={own.open} aria-controls={own.id} title={own.open ? "Hide the chart" : "Open the chart"} onClick={own.onChart}>{own.open ? "Hide chart" : "Chart ›"}</button>
          : chart && "href" in chart && <Link to={chart.href} className="dsc-link dsc-hx-chart" title="Open this coin's page, with its price chart">Chart ›</Link>}
      </div>
      {shape && (own
        ? <button type="button" className="dsc-hx-sp dsc-hx-spb" aria-expanded={own.open} aria-controls={own.id} aria-label={own.open ? "Hide the chart" : "Open the chart of the last 3 hours"} title={own.open ? "Hide the chart" : "Open the chart"} onClick={own.onChart}>{shape}</button>
        : <div className="dsc-hx-sp" aria-hidden="true">{shape}</div>)}
    </>
  );
}

/// A wave card's source when no post is about the wave (lib/discover.ts waveLeadView): "Most bought: <Name> ($SYM)"
/// (the name opens the coin's page) · "<that coin's own line>" (titled as the coin's, not the wave's) · when its first
/// and newest coins launched. Text nodes only.
function WaveLead({ v }: { v: WaveLeadView }) {
  return (
    <span className="dsc-wave-lead">
      <span className="dsc-or-source">Most bought: <Link to={coinLink(v.mint)} title="Open this coin">{v.name}</Link>{v.tick && ` (${v.tick})`}</span>
      {v.when && <span className="dsc-wl-when"><span className="dsc-dot" aria-hidden="true"> · </span>{v.when}</span>}
      {v.line && <span className="dsc-wl-line"><span className="dsc-dot" aria-hidden="true"> · </span><q title={v.lineTitle ?? undefined}>{v.line}</q></span>}
    </span>
  );
}

/// One entry of a list: ONE CARD for everything (the owner's design, Dec 4: a story and a single coin differ only in
/// size), in Trending, New, Both and the dust. A contained block with a header (not a control): the "Subject: what
/// happened" line (SubjectLineBlock, key points underlined), under it the facts line (FactsLine: how old, whose post, the
/// deployer, the kind, the tags), on the right the buyers of the last 5 minutes, big, with "Chart ›" (HeadAtt); under
/// the header, when there is something to say, its updates, its earlier post and the other stories about the same subject,
/// each on a quiet line; a story's counts; then its rows. A story of several coins: its first three rows (the top one its
/// runner) and "+N more coins", which opens the rest in place. A coin alone (a one-coin card or a loose row): one row, no
/// runner, no counts; its line is soloCardLine ("<Name>: No story yet" when there is nothing to say), the deployer said
/// once (in the header, not again on the row). `nar`: narratives are shown. `onPage` / `goTo`: whether a card (by key)
/// is drawn on the page, and scroll to it ("Also about ..."). `e.nw`: a New card's own words (lib/discover-new.ts newEntry).
function Entry({ e, o, nar, open, onToggle, chart, onChart, others, onOthers, onPage, goTo, read }: { read?: ListRead; e: OneEntry & Partial<Pick<NewEntry, "nw">>; o: RowOpts; nar: boolean; open: boolean; onToggle: () => void; chart: boolean; onChart: () => void; others?: boolean; onOthers?: () => void; onPage?: (key: string) => boolean; goTo?: (key: string) => void }) {
  const id = useId(), chartId = useId(), othersId = useId();
  const one = !e.head, nw = e.nw;
  const r0 = e.rows[0];
  if (!r0) return null;
  const h = storyHeader(e, o.now, nar);
  // story attention (a newer server): the buyers of the last 5 minutes and the last 3 hours as a shape, and the control
  // that opens the chart (lib/story-attention.ts); a subject block has no attention record of its own yet
  const g = glance(e.card?.attention, o.now);
  const subj = !!e.card?.subject;
  const five = !!(g && e.card && !subj);
  // the header's parts: the line, and where it comes from. A coin alone: its own line and the source of that coin
  // (another coin's facts left out); a story: its card's line and origin; a New card: its own words (newEntry)
  let SL: SubjectLine | null, origin: OriginPart[] | null;
  // a wave card with no post about the wave (WAVE_HEADER=on): its most-bought coin where the source sits, in place
  // of the origin (whose facts are that coin's, not the wave's)
  const wl = one || nw ? null : waveLeadView(e.card, o.now);
  if (nw) {
    origin = nw.origin; SL = nw.line;
  } else if (one) {
    const L = soloCardLine(e.card, r0, o.now, nar, e.card ? e.coinsN : 1);
    origin = soloOrigin(e.card, r0, L, o.now);
    SL = besideOrigin(L, origin);
  } else {
    origin = wl ? null : originParts(e.card?.origin, o.now, { group: true, post: e.card?.post ?? null });
    const SL0 = subjectLine(e.card, o.now, nar, { coinsN: e.coinsN });
    SL = SL0 ? besideOrigin(SL0, origin) : null;
  }
  // with the server's KIND_NEWS=on "News" comes from the headline itself, never from a narrative kind alone
  const k = nw ? null : one ? entryKind(e.card, r0, o.kindNews) : entryKind(e.card, null, o.kindNews);
  // a coin alone that left the read (its card, or the row itself), or fell under New's minimums: the card says so once,
  // in its header, and is dimmed as a whole (the row is not dimmed a second time)
  const left = e.left || (one && r0.left === true);
  const moved = one && r0.left === true ? r0.moved === true : e.moved;
  const below = nw && one && !left ? (r0 as { below?: string }).below ?? null : null;
  const label = SL && (one || nw) ? `${SL.subject} (${sym(r0)})` : h.kind === "narrative" ? `Story: ${h.title}` : h.kind === "post" ? `${h.title} ${h.sub}` : h.title;
  // the chart reads the card's series; a card with none (led by a story link alone), a loose coin and a New coin have
  // none, and their "Chart ›" opens the coin's page instead (a story of several coins without a series has no one coin to open)
  const ck = five && e.card ? chartKeyOf(e.card) : null;
  const sp = o.lay === "wide" ? sparkGeo(e.card?.attention?.spark, SPARK_W, SPARK_H) : null;
  const chartCtl: ChartCtl | null = ck ? { open: chart, id: chartId, onChart } : one || nw ? { href: coinLink(nw?.coinHref ?? r0.mint) } : null;
  // the big figure: a coin alone, its own 5 minutes (the buyers its row shows; the card's attention record can lag behind
  // it: a coin with 43 buyers read "0 buyers"), else the record's; a story, the card's 5 minutes; else the timeframe's
  const c5 = one ? coinFive(r0) : null;
  const tfTitle = one ? `Wallets that bought this coin over ${tfWords(o.tf)}` : e.distinct ? `Wallets that bought over ${tfWords(o.tf)}, each counted once across the coins of this story` : `Buyers over ${tfWords(o.tf)}, added up over the coins of this story`;
  const att = c5 ? { num: c5.buyers, label: c5.label, title: c5.title }
    : nw ? { num: count(cardTotals(e.rows).buyers5m), label: "buyers · 5 min", title: "Buyers of the last 5 minutes, added up over the coins shown here" }
    : five ? { num: g!.buyers, label: g!.buyersLabel, title: g!.buyersTitle }
    : { num: h.total, label: `${h.unit} · ${tfWords(o.tf)}`, title: tfTitle };
  // the one "why now" pill (a server with STORY_CUES=on; absent otherwise, so nothing changes): none on a card that
  // left the read (its own pill says so); a News pill only on a line that opens (a touch screen reads its note there);
  // with an Update or Back pill the update line says only "12 updates · story since Nov 21", so the age is said once; a
  // News pill hides the kind's own "News"
  const cue = cueShown(e.card?.cue, o.now, { left, line: SL });
  const upd = updatesView(e.card?.updates, o.now, { compact: cue?.pill === "update" || cue?.pill === "back" });
  const hideWord = cue?.pill === "news" && k?.text === "News";
  // story updates and the other stories about the same subject (a server with NARRATIVE_UPDATES=on; absent otherwise)
  const alsoOn = (key: string) => key !== e.card?.key && !!onPage?.(key);
  const also = alsoAboutView(e.card?.alsoAbout, k?.about).filter((x) => alsoOn(x.key));
  // the card's old post, when its new coins lead instead (a newer server; absent otherwise)
  const earlier = earlierView(e.card?.earlier, o.now);
  const statePill = left ? <span className="dsc-pill sm st-left" title={moved ? REGROUPED_TITLE : one ? "The server stopped listing this coin; it goes once the page is idle" : "The server stopped listing this story; it goes once the page is idle"}>{moved ? REGROUPED_PILL : LEFT_PILL}</span>
    : below ? <span className="dsc-pill sm st-left" title="It fell under the minimum set above; it goes once the list is idle">{below}</span> : null;
  const { shown, more } = one ? { shown: [left || below ? { ...r0, left: false, below: undefined } : r0], more: 0 } : storySplit(e.rows, open);
  // how old: the post's own time when the origin has one (FactsLine), else the launch of the coin shown first
  const ag = rowAge(r0, o.now);
  const age = nw ? { text: nw.age, title: LAUNCH_AGE_TITLE } : ag.text === "—" || wl ? null : { text: ag.text.endsWith("+") ? ag.text : `${ag.text} ago`, title: one ? (ag.title === "Age" ? LAUNCH_AGE_TITLE : ag.title) : "When the coin shown first launched" };
  // a story's counts on a line of their own: its timeframe's buyers (unless that is the big figure's own 5 minutes) and
  // its coins, what they are priced in when any has a pair ("all priced in $ZEC", "2 in $ZEC · 3 in SOL"), a wave's tags
  // (a server with WAVE_CARDS=on); a New card: how many wallets launched this name. A coin alone's row already says its
  // numbers, so it has no such line
  const mix = one ? null : pairMix(e.rows);
  const subs = one || nw ? null : waveSubsText(e.card?.wave);
  const subsTitle = e.card?.wave?.also?.length
    ? "Topic tags of this wave's coins, with how many coins carry each (a model's reading of each coin)"
    : "Topic tags inside this wave, with how many of its coins carry each (a model's reading of each coin)";
  // same-name coins: the one row is the group's lead, with the others under it (GroupBlock)
  const grp = nw?.group, lead = grp ? leadView(r0, grp.g, o.now) : undefined;
  const facts = nw ? (nw.launch && (
    <div className="dsc-hx-facts">
      <span title="Every launch of this name in the last hour, listed here or not, and the different wallets behind them"><b>{nw.launch.wallets}</b> wallets launched <b>{nw.launch.coins}</b> of these in the last hour</span>
      <span title="Coins of this card in view now">{nw.launch.shown}</span>
    </div>
  )) : one ? null : (
    <div className="dsc-hx-facts">
      {five && (o.tf !== "5m" || h.total !== g!.buyers) && <span title={tfTitle}><b>{h.total}</b> {h.unit} · {tfWords(o.tf)}</span>}
      <span>{h.count}</span>
      {mix && <span title="What the coins of this story are priced in: a coin priced in another token moves with it">{mix}</span>}
      {subs && <span title={subsTitle}>{subs}</span>}
    </div>
  );
  return (
    <li className={`dsc-story${one ? " one" : ""}${left || below ? " left" : ""}${nw ? " nw" : ""}${nw?.fresh ? " fresh" : ""}`} data-entry={e.key}>
      <div className={`dsc-hx${sp ? " has-sp" : ""}`}>
        <div className="dsc-hx-main">
          {SL && <SubjectLineBlock L={SL} plain foot={cue?.pill === "news" ? cue.title : undefined} />}
          <FactsLine pill={statePill} fresh={nw?.fresh} age={age} cue={<CuePill c={cue} />} parts={origin} lead={wl ? <WaveLead v={wl} /> : undefined} kind={<KindTag k={k} subject={SL?.subject} hideWord={hideWord} />} L={SL} />
        </div>
        <HeadAtt num={att.num} label={att.label} title={att.title} sp={sp} chart={chartCtl} />
      </div>
      {(earlier || upd || also.length > 0 || nw?.story) && (
        <div className="dsc-hx-more">
          {nw?.story && <StoryLinesView s={nw.story} />}
          <EarlierLine e={earlier} />
          <UpdatesLine u={upd} />
          {goTo && <AlsoAbout items={also} has={alsoOn} go={goTo} />}
        </div>
      )}
      {ck && chart && <div id={chartId}><StoryChart storyKey={ck} postAt={e.card?.post?.at ?? null} label={label} marks={upd ? upd.items.map((x) => x.at) : undefined} /></div>}
      {facts}
      <ul id={id} className="dsc-st-rows" aria-label={one ? `The coin of ${label}` : `Coins of ${label}`}>
        {shown.map((r, i) => <Fragment key={r.mint}><RowAndCopies r={r} o={o} runner={!one && !nw && i === 0 && !r.left} noDep={one && (originHasDeployer(origin) || nw?.saysDeployer === true)} isNew={nw?.older.some((x) => x.key === nameKey(r.name))} lead={lead} /></Fragment>)}
      </ul>
      {grp && lead && read && onOthers && <GroupBlock grp={grp} r0={r0} lead={lead} label={label} o={o} open={others === true} onToggle={onOthers} read={read} drawn={nw?.older} />}
      {!!nw?.older.length && <ul className="dsc-st-rows dsc-olds" aria-label={`Older coins named like ${label}`}>{nw.older.map((x) => <OlderCoinRow key={x.mint} x={x} lay={o.lay} />)}</ul>}
      {more > 0 && (
        <p className="dsc-st-more">
          <button type="button" className="linkish dsc-link" aria-expanded={open} aria-controls={id} onClick={onToggle}>{moreCoins(more, open)}</button>
        </p>
      )}
      {nw?.olderMore && !nw.hidden && <p className="dsc-st-more dsc-others"><span className="dsc-old-more" title={OLDER_MORE_TITLE}>{nw.olderMore}</span></p>}
      {nw?.hidden && onOthers && (
        <>
          <p className="dsc-st-more dsc-others">
            <button type="button" className="linkish dsc-link" aria-expanded={others === true} aria-controls={othersId} title={HIDDEN_TITLE} onClick={onOthers}>{hiddenText(nw.hidden.n, others === true)}</button>
            {nw.olderMore && <span className="dsc-old-more" title={OLDER_MORE_TITLE}>{nw.olderMore}</span>}
            {nw.why && <span className="dsc-others-why" title={WHY_TITLE}>{nw.why}</span>}
          </p>
          <ul id={othersId} className="dsc-st-rows" hidden={others !== true} aria-label={`Other launches of ${label}`}>
            {others === true && nw.hidden.rows.map((r) => <CoinRow key={r.mint} c={r} t={o.t} tf={o.tf} now={o.now} dup under lay={o.lay} />)}
            {others === true && nw.hidden.copies.map((k) => (
              <li key={k.mint} className="dsc-copyrow">
                <Link className="dsc-copy-mint" to={coinLink(k.mint)}>{short(k.mint)}</Link>
                <span className="dsc-copy-facts">{copyWords(k, o.now)}</span>
              </li>
            ))}
            {others === true && nw.hidden.rest > 0 && <li className="dsc-copyrow"><span className="dsc-copy-facts">and {plural(nw.hidden.rest, "smaller launch", "smaller launches")}</span></li>}
          </ul>
        </>
      )}
    </li>
  );
}

/// STORY_CARDS=on (lib/discover-new.ts storyLines): "Also: ..." and "Earlier: ..." under a New card's header, quiet lines.
function StoryLinesView({ s }: { s: StoryLines }) {
  return (
    <>
      {s.also && <p className="dsc-earlier dsc-story-line" title={s.title}><span className="dsc-earlier-t">{s.also}</span></p>}
      {s.earlier && <p className="dsc-earlier dsc-story-line" title={s.title}><span className="dsc-earlier-t">{s.earlier}</span></p>}
    </>
  );
}

/// The list a grouped card is on: `asOf` names the read on screen, `paused` says it was applied with the list in use, `inUse`
/// says whether it is in use at this moment.
type ListRead = { asOf: number; paused: boolean; inUse: () => boolean };
/// The rows behind "Show all N", read when the list is opened and again with the New list's own reads (at most every
/// OPENED_GAP_MS), only while it is open. In use the rows on screen stay, in place, and take fresh figures; the last answer is
/// laid out whole once the list is idle. A list closed and opened again within the gap shows the answer it had.
function useGroupRows(key: string, open: boolean, { asOf, paused, inUse }: ListRead): { list: Opened | null; error: string | null; retry: () => void } {
  const [list, setList] = useState<Opened | null>(null);
  const [error, setError] = useState<string | null>(null);
  const last = useRef<{ d: NewGroup; key: string; at: number } | null>(null);
  const busy = useRef(false), alive = useRef(true), openRef = useRef(open);
  openRef.current = open;
  const inUseRef = useRef(inUse); inUseRef.current = inUse;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const load = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    api.newGroup(key).then((d) => {
      if (!alive.current) return;
      last.current = { d, key, at: Date.now() };
      setError(null);
      if (openRef.current) setList((was) => mergeOpened(d, was, inUseRef.current()));
    }, () => { if (alive.current) setError(GROUP_FAIL); }).finally(() => { busy.current = false; });
  }, [key]);
  useEffect(() => {
    if (!open) { setList(null); setError(null); return; }
    const l = last.current, fresh = l && l.key === key && Date.now() - l.at < OPENED_GAP_MS;
    if (l && l.key === key) setList((was) => (was ? (paused ? was : mergeOpened(l.d, was, false)) : fresh ? mergeOpened(l.d, null, false) : null));
    if (!fresh) load();
  }, [open, key, asOf, paused, load]);
  const retry = useCallback(() => { setError(null); load(); }, [load]);
  return { list, error, retry };
}
/// Under a grouped card's lead: its second row, the footer and, opened, the other coins of the name. `drawn`: the card's older
/// coins of the name drawn under it already (OG_TAG): an older coin of OG_WOKE that is one of them is not drawn twice.
function GroupBlock({ grp, r0, lead, label, o, open, onToggle, read, drawn }: { grp: NonNullable<NewEntry["nw"]["group"]>; r0: StoryShown; lead: LeadView; label: string; o: RowOpts; open: boolean; onToggle: () => void; read: ListRead; drawn?: readonly { mint: string }[] }) {
  const skip = useMemo(() => new Set((drawn ?? []).map((x) => x.mint)), [drawn]);
  const { g, key, launch } = grp, two = g.second?.tag === "old" && skip.has(g.second.mint) ? null : g.second, foot = groupFoot(g, r0.mint, launch), chart = o.lay !== "two";
  const opened = open && foot !== null;
  const { list, error, retry } = useGroupRows(key, opened, read);
  return (
    <>
      {two && <ul className="dsc-st-rows" aria-label={two.tag === "tick" ? `A coin of another name with the ticker of ${label}` : two.tag === "old" ? `An older coin with the ticker or name of ${label}` : `Another coin named like ${label}`}><SlimRow v={slimView(two, lead.coin, r0.name, o.now)} chart={chart} /></ul>}
      {foot && <GroupFooter foot={foot} open={opened} onToggle={onToggle} list={list ? openedView(list, g, r0, o.now, skip) : null} error={error} onRetry={retry} chart={chart} label={label} />}
    </>
  );
}

/// The wake-up alerts' switch, a quiet control at the end of Trending's status line: the bell and a word (a narrow list
/// keeps the bell); what it does is in its title and its name for a screen reader.
const ALERT_SHORT = { off: "Alerts", on: "Alerts on", denied: "Alerts blocked", unsupported: "No alerts" } as const;
function AlertButton() {
  const { ui, toggle } = useWakeAlertSwitch();
  const live = ui === "on" || ui === "off";
  return (
    <button type="button" className={`dsc-alert${ui === "on" ? " on" : ""}`} aria-pressed={ui === "on"} aria-label={ui === "off" ? "Alert me when a family wakes up" : ALERT_SHORT[ui]} disabled={!live} title={ALERT_TITLE[ui]} onClick={toggle}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
      <span className="dsc-alert-t">{ALERT_SHORT[ui]}</span>
    </button>
  );
}

/// Arrow keys between the buttons of a tab list or a radio group (one tab stop for the group).
function roveKeys<K extends string>(keys: readonly K[], value: K, set: (k: K) => void) {
  return (e: ReactKeyboardEvent<HTMLElement>) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    // React clears currentTarget once the handler returns: kept for the focus after the re-render
    const group = e.currentTarget;
    const i = (keys.indexOf(value) + d + keys.length) % keys.length;
    set(keys[i]);
    queueMicrotask(() => group.querySelectorAll<HTMLElement>("[role=radio],[role=tab]")[i]?.focus());
  };
}
function Seg<K extends string>({ label, items, value, onChange, className = "" }: { label: string; items: readonly { key: K; text: string; title: string }[]; value: K; onChange: (k: K) => void; className?: string }) {
  return (
    <div className={`dsc-seg ${className}`.trim()} role="radiogroup" aria-label={label} onKeyDown={roveKeys(items.map((x) => x.key), value, onChange)}>
      {items.map((x) => <button key={x.key} type="button" role="radio" aria-checked={x.key === value} tabIndex={x.key === value ? 0 : -1} className={x.key === value ? "on" : ""} title={x.title} onClick={() => onChange(x.key)}>{x.text}</button>)}
    </div>
  );
}

// ---- the view, read every 10 s and held while in use

type Held<S> = {
  state: S | null; setState: Dispatch<SetStateAction<S | null>>; error: string | null; stale: boolean; retry: () => void; readNow: () => void;
  /// the key the state on screen was read for (the timeframe its numbers and labels belong to)
  shownKey: string | null;
  /// the last read was applied with the order held
  paused: boolean;
  /// whether the list is in use now (or a ticket is open over it)
  inUse: () => boolean;
  areaRef: (el: HTMLDivElement | null) => void;
  areaProps: { onPointerEnter: (e: ReactPointerEvent) => void; onPointerDown: (e: ReactPointerEvent) => void; onPointerLeave: (e: ReactPointerEvent) => void; onBlur: (e: ReactFocusEvent<HTMLDivElement>) => void };
};
/// The last answer of a list, kept by the page while the list is not shown.
type HeldCache<B> = MutableRefObject<{ d: B; key: string; at: number } | null>;
/// A kept answer older than this is not drawn again: the list starts with its loading shape instead.
const CACHE_MS = 60_000;
/// `key` names what is read (the timeframe): a state of another key is `stale` (dimmed) until the first read of this
/// one. `merge` gets what is on screen, whether the order is held, and when the read's answer arrived (ms, this
/// browser's clock), for the live prices. `cache`: where the last answer is kept, and drawn from at once when the list
/// comes back within CACHE_MS. `gapMs`: at least this long between two reads (0: every DISCOVER_POLL_MS). `read(fresh)`:
/// fresh for a read asked for outside the timer (`readNow`), which goes past the browser's HTTP cache.
function useHeld<B, S>(key: string, read: (fresh?: boolean) => Promise<B>, merge: (b: B, was: S | null, hold: boolean, readAt: number) => S, frozen: boolean, { cache, gapMs }: { cache?: HeldCache<B>; gapMs?: () => number } = {}): Held<S> {
  const [kept] = useState(() => { const c = cache?.current; return c && c.key === key && Date.now() - c.at < CACHE_MS ? c : null; });
  const [state, setState] = useState<S | null>(() => (kept ? merge(kept.d, null, false, kept.at) : null));
  const stateRef = useRef(state); stateRef.current = state;
  const [error, setError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(kept ? key : null);
  const [nonce, setNonce] = useState(0);
  const readRef = useRef(read); readRef.current = read;
  const mergeRef = useRef(merge); mergeRef.current = merge;
  const gapRef = useRef(gapMs); gapRef.current = gapMs;
  const frozenRef = useRef(frozen); frozenRef.current = frozen;
  const [paused, setPaused] = useState(false);
  // a read asked for outside the timer (`readNow`); one asked for while another is under way follows it
  const loadRef = useRef<() => void>(() => {});
  // a mouse over the lists; a finger gives no hover (pointerleave follows every tap), so a touch or pen holds them
  // for TOUCH_HOLD_MS after its last pointerdown there (a tap, or the start of a scroll), and a timer settles it after
  const over = useRef(false);
  const touchedAt = useRef(0);
  const touchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const areaEl = useRef<HTMLDivElement | null>(null);
  const areaRef = useCallback((el: HTMLDivElement | null) => { areaEl.current = el; if (!el) over.current = false; }, []);
  // only keyboard focus counts (a clicked button keeps focus on Windows, which would hold the order for good)
  // (an open reward popover or detail panel counts too: its row must not move from under it)
  const held = () => over.current || !!areaEl.current?.querySelector(".dsc-rw[aria-expanded=true], .dsc-g-d[aria-expanded=true]") || Date.now() - touchedAt.current < TOUCH_HOLD_MS || !!areaEl.current?.querySelector(":focus-visible");
  // the latest answer, with the key it was read for and when it arrived
  const lastBody = useRef<{ d: B; key: string; at: number } | null>(kept);
  // the latest read, applied: in the server's shape once idle, merged into what is on screen while still held (a read
  // that landed under the ticket is applied when it closes, and its key is then the one on screen)
  const settle = () => {
    const b = lastBody.current;
    if (frozenRef.current || b === null || stateRef.current === null) return;
    const hold = held();
    setPaused(hold);
    setState((was) => (was ? mergeRef.current(b.d, was, hold, b.at) : was));
    setLoadedKey(b.key);
  };
  const settleRef = useRef(settle); settleRef.current = settle;
  useEffect(() => settleRef.current(), [frozen]);
  useEffect(() => () => clearTimeout(touchTimer.current), []);
  useEffect(() => {
    let alive = true, busy = false, again = false, last = 0;
    const load = (fresh = false) => {
      if (busy || document.hidden || frozenRef.current) return;
      busy = true;
      readRef.current(fresh).then((d) => {
        if (!alive) return;
        const at = Date.now();
        last = at; lastBody.current = { d, key, at };
        if (cache) cache.current = lastBody.current;
        setError(null);
        // the ticket opened while this read was under way: kept for settle, not applied under it
        if (frozenRef.current) return;
        const hold = held() && stateRef.current !== null;
        setPaused(hold);
        setState((was) => mergeRef.current(d, was, hold, at));
        setLoadedKey(key);
      }, (e) => { if (alive) setError(errorMessage(e)); }).finally(() => { busy = false; if (again && alive) { again = false; load(true); } });
    };
    loadRef.current = () => { if (busy) again = true; else load(true); };
    load();
    const timer = setInterval(() => { if (Date.now() - last >= (gapRef.current?.() ?? 0)) load(); }, DISCOVER_POLL_MS);
    // back on the tab: read at once when the view on screen is older than one interval
    const onVisible = () => { if (!document.hidden && Date.now() - last >= Math.max(DISCOVER_POLL_MS, gapRef.current?.() ?? 0)) load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nonce]);
  const retry = useCallback(() => { setError(null); setNonce((n) => n + 1); }, []);
  const readNow = useCallback(() => loadRef.current(), []);
  const heldRef = useRef(held); heldRef.current = held;
  const inUse = useCallback(() => frozenRef.current || heldRef.current(), []);
  const areaProps: Held<S>["areaProps"] = {
    onPointerEnter: (e) => { if (e.pointerType === "mouse") over.current = true; },
    onPointerDown: (e) => {
      if (e.pointerType === "mouse") return;
      touchedAt.current = Date.now();
      clearTimeout(touchTimer.current);
      touchTimer.current = setTimeout(() => settleRef.current(), TOUCH_HOLD_MS + 50);
    },
    onPointerLeave: (e) => { if (e.pointerType === "mouse") { over.current = false; settle(); } },
    onBlur: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) queueMicrotask(() => settleRef.current()); },
  };
  return { state, setState, error, stale: state !== null && loadedKey !== key, retry, readNow, shownKey: loadedKey, paused, inUse, areaRef, areaProps };
}

const Skel = ({ n = 3 }: { n?: number }) => (
  <ul className="dsc-list" aria-busy="true" aria-label="Loading the list">{Array.from({ length: n }, (_, i) => (
    <li key={i} className="dsc-card dsc-skel"><div className="dsc-skel-head"><Skeleton h={ROW_LOGO_PX} w={ROW_LOGO_PX} r={12} /><span><Skeleton h={14} w={`${40 - i * 6}%`} /><Skeleton h={10} w={`${64 - i * 8}%`} /></span></div><Skeleton h={10} w="80%" /></li>
  ))}</ul>
);

/// Live prices: the stream's trades of the coins on screen (`mints`), handed to `apply` in batches, one render per
/// LIVE_FLUSH_MS however busy the stream is.
function useLivePrices(mints: ReadonlySet<string>, apply: (by: Map<string, LiveTrade[]>) => void) {
  const mintsRef = useRef(mints); mintsRef.current = mints;
  const applyRef = useRef(apply); applyRef.current = apply;
  const queue = useRef<LiveTrade[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = useCallback(() => {
    timer.current = undefined;
    const q = queue.current;
    queue.current = [];
    if (q.length) applyRef.current(tradesByMint(q));
  }, []);
  useEvents({
    trade: (tr) => {
      if (!mintsRef.current.has(tr.mint) || !(typeof tr.priceUsd === "number" && tr.priceUsd > 0)) return;
      if (queue.current.length >= LIVE_QUEUE_MAX) queue.current.shift();
      queue.current.push({ mint: tr.mint, time: tr.time, priceUsd: tr.priceUsd, at: Date.now() });
      if (timer.current === undefined) timer.current = setTimeout(flush, LIVE_FLUSH_MS);
    },
  }, mints.size > 0);
  useEffect(() => () => clearTimeout(timer.current), []);
}

/// What the reader opened (stories in full, charts), by entry key: kept by the page, so it outlasts a switch of the view.
type OpenSet = { set: ReadonlySet<string>; toggle: (key: string) => void; change: Dispatch<SetStateAction<ReadonlySet<string>>> };
function useOpenSet(): OpenSet {
  const [set, change] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback((key: string) => change((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; }), []);
  return useMemo(() => ({ set, toggle, change }), [set, toggle]);
}
/// What both lists are drawn with. `both`: the two stand side by side (each then has a title of its own).
type ListProps = { t: TradeCtl; frozen: boolean; now: number; both: boolean; opened: OpenSet; charts: OpenSet };

/// The amount a Buy button trades, with the way to change it.
const BuyAmount = ({ t }: { t: TradeCtl }) => (
  <span className="dsc-slots">
    <b className="dsc-amt" title={t.instant ? "Buy trades this amount at once" : "Buy opens the trade with this amount filled in"}>{t.sol} SOL</b>
    <button type="button" className="linkish dsc-link" title="Change the buy amount in Trade settings" aria-label="Edit the buy amount" onClick={() => openTradeSettings()}>Edit</button>
  </span>
);
/// A list's title, only when two lists stand side by side (alone, the page's switch names it).
const ColTitle = ({ title, sub }: { title: string; sub: string }) => <header className="dsc-tt"><h2>{title}</h2><p>{sub}</p></header>;
/// The first entries, then "Show 20 more" with what waits behind it.
function More({ rest, words, onMore }: { rest: number; words: string; onMore: () => void }) {
  return rest > 0 ? (
    <p className="dsc-page-more">
      <button type="button" className="btn sm ghost" onClick={onMore}>{showMore(rest)}</button>
      {words && <span className="dsc-page-n">{words}</span>}
    </p>
  ) : null;
}

/// Trending: the stories and coins being bought over the timeframe.
function TrendingList({ t, frozen, now, both, opened, charts, tf, setTf, rowSort, setRowSort, cache }: ListProps & { tf: Tf; setTf: (v: Tf) => void; rowSort: RowSort; setRowSort: (v: RowSort) => void; cache: HeldCache<Stories> }) {
  const [showDust, setShowDust] = useState(false);
  // the list's floors as the server applied them, with the timeframe they are for (the empty line's words)
  const [meta, setMeta] = useState<{ tf: Tf; floor?: number; candidates?: number } | null>(null);
  // a live price is carried over a read by when it arrived against when the read arrived (one clock, this browser's)
  const merge = useCallback((d: Stories, was: StoriesView | null, hold: boolean, readAt: number) => carryLiveStories(storiesView(d, was, hold), was, readAt), []);
  const held = useHeld<Stories, StoriesView>(tf, (fresh) => api.stories(tf, fresh).then((d) => { setMeta({ tf, floor: d.floor, candidates: d.candidates }); return d; }), merge, frozen, { cache });
  const view = held.state;
  // a post it shows was stored (POST_PUSH=on, lib/post-push.ts): read once more, at most once per 500 ms (readNow never
  // runs over a read under way); without the event the 10 s poll is all
  const { readNow } = held;
  const readSoon = useMemo(() => throttled(readNow), [readNow]);
  useEffect(() => () => readSoon.cancel(), [readSoon]);
  useEvents({ post: (p) => { if (trendingWants(view, p)) readSoon(); } }, view !== null);
  // narratives: drawn only when the server tags them and the read holds a narrative card
  const nar = narrativesOn(view);
  const shown = useMemo(() => (view ? shownStories(view) : null), [view]);
  // ---- one list: stories and single coins ranked together (lib/discover.ts oneList). While the list is in use (the
  // last read was applied held) the entries and their rows keep the order on screen.
  const orderRef = useRef<OneOrder | null>(null);
  const list = useMemo(() => {
    if (!shown) return null;
    const r = oneList(shown, nowS(), orderRef.current, held.paused, rowSort);
    orderRef.current = r.order;
    return r.entries;
  }, [shown, held.paused, rowSort]);
  // the reader's own filters (kept in this browser) over the entries read: no read of its own
  const [filters, setFilters] = useListFilters("trending");
  const [fOpen, setFOpen] = useState(false), [reveal, setReveal] = useState(false);
  const fBtn = useRef<HTMLButtonElement>(null);
  // ages move on while the list is held (the same `list`): read again each minute of the page's clock
  const nowMin = Math.floor(now / 60); // `now`: unix s
  const filtered = useMemo(() => filterEntries(list ?? [], filters, { nowS: nowMin * 60 }), [list, filters, nowMin]);
  const entries = reveal ? list : filtered.entries;
  const hid = hiddenLine(filtered.hiddenN, reveal);
  // a story opened, then cut by a read to the rows always shown, is closed again: grown back later it shows three
  // rows and "+N more coins", not everything at once. A story off this list (another page, one read) stays open.
  const { change: changeOpened } = opened;
  useEffect(() => {
    if (!list) return;
    changeOpened((s) => closeShrunk(s, list));
  }, [list, changeOpened]);
  // the entries shown: the first PAGE_ENTRIES, and PAGE_ENTRIES more a click; back to one page on another timeframe
  const [limit, setLimit] = useState(PAGE_ENTRIES);
  useEffect(() => { setLimit(PAGE_ENTRIES); }, [tf]);
  // ---- live numbers
  const mints = useMemo(() => storyMints(view, showDust), [view, showDust]);
  const setView = held.setState;
  useLivePrices(mints, (by) => setView((v) => (v ? liveStories(v, by) : v)));

  const tfItems = TFS.map((k) => ({ key: k, text: k, title: TF_TITLE[k] }));
  // while the first read of a new timeframe is under way the rows still hold the last one's numbers: they keep its
  // labels (dimmed), and a read that fails says so with a retry instead of leaving them under the new labels silently
  const shownTf = held.stale ? parseTf(held.shownKey) : tf;
  const status = listStatus({ error: held.error, hasRows: view !== null, paused: held.paused, stale: held.stale });
  const m = meta && meta.tf === shownTf ? meta : null;
  const page = pageEntries(entries ?? [], limit);
  const rest = useMemo(() => moreCounts((entries ?? []).slice(page.shown.length)), [entries, page.shown.length]);
  const ungrouped = view ? ungroupedLine(view.hiddenRows, shownTf) : null;
  const pause = pausedLine(view?.paused, now);
  const lay: Layout = both ? "two" : "wide";
  // a ticker repeated anywhere on the list shows the start of its mint
  const dups = useMemo(() => repeatedSyms(page.shown.flatMap((e) => e.rows)), [page.shown]);
  const o: RowOpts = { t, tf: shownTf, now, dups, sort: rowSort, kindNews: view?.kindNews === true, lay };
  // the cards drawn on this page (a story's, a coin alone's), by each of their card keys, for "Also about ..." (which
  // scrolls to one)
  const storyAt = useMemo(() => {
    const m = new Map<string, string>();
    for (const e of page.shown) {
      if (!e.card) continue;
      for (const k of [e.card.key, ...(Array.isArray(e.card.keys) ? e.card.keys : [])]) if (typeof k === "string" && !m.has(k)) m.set(k, e.key);
    }
    return m;
  }, [page.shown]);
  const onPage = useCallback((key: string) => storyAt.has(key), [storyAt]);
  const goTo = useCallback((key: string) => {
    const at = storyAt.get(key);
    if (!at || typeof document === "undefined") return;
    const el = Array.from(document.querySelectorAll<HTMLElement>("[data-entry]")).find((x) => x.dataset.entry === at);
    if (!el) return;
    const still = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
  }, [storyAt]);
  const n = trendCount(entries?.length ?? 0, tfWords(shownTf));
  const entry = (e: OneEntry) => <Entry key={e.key} e={e} o={o} nar={nar} open={opened.set.has(e.key)} onToggle={() => opened.toggle(e.key)} chart={charts.set.has(e.key)} onChart={() => charts.toggle(e.key)} onPage={onPage} goTo={goTo} />;
  return (
    <section className="dsc-col" aria-label="Trending">
      {both && <ColTitle title="Trending" sub="being bought now" />}
      <div className="dsc-tools">
        <span className="dsc-tool"><span className="dsc-sortk opt" aria-hidden="true">Coins by</span><Seg label="Order a story's coins by" items={ROW_SORTS} value={rowSort} onChange={setRowSort} /></span>
        <span className="dsc-tool"><span className="dsc-sortk opt" aria-hidden="true">Window</span><Seg label="Timeframe" items={tfItems} value={tf} onChange={setTf} /></span>
        <FiltersButton n={activeCount(filters)} open={fOpen} onOpen={() => setFOpen(true)} btnRef={fBtn} />
        <BuyAmount t={t} />
      </div>
      {fOpen && <FiltersPanel list="trending" f={filters} setF={(f) => { setFilters(f); setLimit(PAGE_ENTRIES); }} onClose={() => setFOpen(false)} returnFocus={fBtn} tfWords={tf} />}
      {/* one line of a fixed height in both lists, so the first cards of Both start level: the count, then one quiet word
          (the order is held while the list is in use, a read failed, the tagger is paused), cut, never wrapped */}
      <div className="dsc-cnt">
        <span className="dsc-cnt-n">{view ? <><b>{n.n}</b> {n.text}</> : "Reading the list"}</span>
        {hid && <span className="dfl-hidden"><span className="t"><span className="wd">{hid.text}</span><span className="nr">{hid.short}</span> ·</span><button type="button" className="linkish dsc-link" title={hid.title} onClick={() => setReveal((v) => !v)}>{hid.act}</button></span>}
        {held.stale && held.error ? (
          <span className="dsc-status on" role="status" title={held.error}>Could not load the {tf} numbers; the dimmed rows show {shownTf}. <button type="button" className="linkish dsc-link" onClick={held.retry}>Retry</button></span>
        ) : <span className={`dsc-status${status ? "" : " idle"}`} role="status" title={status || undefined}>{status}</span>}
        {pause && !(held.stale && held.error) && <span className="dsc-status pause" title={pause.title}>{pause.text}</span>}
        <Link to="/timeline" className="dsc-link dsc-cnt-l" title="Every story Spore recorded, by when it started"><span className="wd">Story timeline</span><span className="nr">Timeline</span></Link>
        <AlertButton />
      </div>
      <div className={`dsc-panel${held.stale ? " stale" : ""}`} aria-busy={held.stale || undefined} ref={held.areaRef} {...held.areaProps}>
        {view === null || shown === null ? (
          held.error ? <ErrorBox error="The list could not be loaded." retry={held.retry} details={held.error} /> : <Skel />
        ) : (
          <>
            {shown.total === 0 && <p className="dsc-empty">{emptyTrending(shownTf, m?.floor, m?.candidates)}</p>}
            {page.shown.length > 0 && (
              <section className="dsc-sec" aria-label={`Stories and coins, most buyers over ${tfWords(shownTf)} first`}>
                <Table lay={lay} tf={shownTf}>{page.shown.map(entry)}</Table>
                <More rest={page.rest} words={rest} onMore={() => setLimit(page.shown.length + PAGE_ENTRIES)} />
                {ungrouped && <p className="dsc-more-note">{ungrouped}</p>}
              </section>
            )}
            {shown.dustN > 0 && (
              <section className="dsc-sec" aria-label="Hidden as bot dust">
                <p className="dsc-dust-line">
                  <span title={DUST_NOTE}>{dustLine(shown.dustN)}</span><span aria-hidden="true"> · </span>
                  <button type="button" className="linkish dsc-link" aria-expanded={showDust} onClick={() => setShowDust((v) => !v)}>{showDust ? "Hide" : "Show"}</button>
                </p>
                {showDust && (
                  <>
                    <p className="dsc-more-note">{DUST_NOTE}{shown.dustN > shown.dust.length ? ` Showing ${count(shown.dust.length)} of ${count(shown.dustN)}.` : ""}</p>
                    {/* each dust coin as a coin alone: the same card and the same row, with its "Paper cap" / "Tiny buys" chip */}
                    {shown.dust.length > 0 && <Table lay={lay} tf={shownTf}>{shown.dust.map((r) => entry({ key: `dust:${r.mint}`, card: null, rows: [r], head: false, ...tfTotals([r], now), left: r.left === true, moved: r.moved === true }))}</Table>}
                  </>
                )}
              </section>
            )}
            {nar && <p className="dsc-more-note">{MODEL_NOTE}</p>}
          </>
        )}
      </div>
    </section>
  );
}

/// How much of the window's top the site's bar covers: a list whose top is above this is scrolled past.
const NAV_PX = 62;
/// A server without the view is asked again only now and then: it is switched on by a restart, not by waiting.
const OFF_POLL_MS = 120_000;
/// The New list's two minimums in a few words ("$4K · 5+ holders"): the filters' own minimum when it is over the list's.
function minWords(min: NewMin, f: { num: { mcap: { min?: number }; holders: { min?: number } } }): string {
  const m = Math.max(min.mcap, f.num.mcap.min ?? 0), h = Math.max(min.holders, f.num.holders.min ?? 0);
  return `${usd(m)} · ${h > 0 ? `${count(h)}+ holders` : "any holders"}`;
}
/// New: the coins of the last hour over the reader's two minimums, newest launch first (lib/discover-new.ts).
function NewList({ t, frozen, now, both, opened, charts, cache }: ListProps & { cache: HeldCache<NewCoins> }) {
  const [min, setMinState] = useState<NewMin>(() => ({ mcap: readPref(store, MIN_MCAP_KEY, parseMinMcap), holders: readPref(store, MIN_HOLDERS_KEY, parseMinHolders) }));
  // the reader's own filters (kept in this browser) join the two minimums as `keep`; "show" sets them aside for now
  const [filters, setFilters] = useListFilters("new");
  const [fOpen, setFOpen] = useState(false), [reveal, setReveal] = useState(false);
  const fBtn = useRef<HTMLButtonElement>(null);
  const keep = useMemo(() => (rowsFiltered(filters) ? (r: Parameters<typeof rowWhy>[0]) => rowWhy(r, filters, { nowS: nowS() }) : undefined), [filters]);
  const eff = useMemo<NewMin>(() => (keep && !reveal ? { ...min, keep } : { mcap: min.mcap, holders: min.holders }), [min, keep, reveal]);
  const minRef = useRef(eff); minRef.current = eff;
  const top = useRef<HTMLDivElement>(null);
  // scrolled past the list's top: a card joining above would push what is being read, so it waits
  const merge = useCallback((d: NewCoins, was: NewView | null, hold: boolean, readAt: number) =>
    mergeNew(d, was, { hold, wait: (top.current?.getBoundingClientRect().top ?? NAV_PX) < NAV_PX, min: minRef.current, nowMs: readAt }), []);
  const offRef = useRef(false);
  const held = useHeld<NewCoins, NewView>("new", () => api.newCoins().then(
    // an answer of another shape (a server that knows no such address) counts as not switched on, like a 404
    (d) => (d && Array.isArray(d.cards) ? d : NEW_OFF),
    (e) => { if (e instanceof ApiError && e.status === 404) return NEW_OFF; throw e; },
  ), merge, frozen, { cache, gapMs: () => (offRef.current ? OFF_POLL_MS : 0) });
  const view = held.state, setView = held.setState;
  // the server says when a new launch crossed a minimum: the list is read at once, not at the next turn of the timer
  useEvents({ newcoins: held.readNow }, view !== null && !view.off);
  offRef.current = view?.off === true;
  const setMin = (v: NewMin) => {
    setMinState({ mcap: v.mcap, holders: v.holders }); writePref(store, MIN_MCAP_KEY, String(v.mcap)); writePref(store, MIN_HOLDERS_KEY, String(v.holders));
  };
  const [limit, setLimit] = useState(PAGE_ENTRIES);
  // the minimums or the filters changed: the last read again under them, at once (setMinNew); the first page again
  const effAt = useRef(eff);
  useEffect(() => {
    if (effAt.current === eff) return;
    effAt.current = eff;
    setView((s) => (s ? setMinNew(s, eff) : s));
    setLimit(PAGE_ENTRIES);
  }, [eff, setView]);
  const same = useMemo(() => applySame(view?.cards ?? [], filters), [view, filters]);
  const cards = reveal ? view?.cards ?? [] : same.cards;
  const byKeep = useMemo(() => (view && keep ? hiddenByFilters(view, { ...min, keep }) : 0), [view, keep, min]);
  const hid = hiddenLine(byKeep + same.hiddenN, reveal);
  const mints = useMemo(() => newMints(view), [view]);
  useLivePrices(mints, (by) => setView((v) => (v ? liveNew(v, by) : v)));
  const entries = useMemo(() => (view ? cards.map((c) => newEntry(c, now, Date.now(), opened.set.has(`new:${c.uid}`), view.min)) : []), [view, cards, now, opened.set]);
  const page = pageEntries(entries, limit);
  const dups = useMemo(() => repeatedSyms(page.shown.flatMap((e) => e.rows)), [page.shown]);
  const lay: Layout = both ? "two" : "new";
  const o: RowOpts = { t, tf: "5m", now, dups, sort: "mcap", lay };
  const status = listStatus({ error: held.error, hasRows: view !== null, paused: held.paused, stale: held.stale });
  // the count is of the rows the page draws, so it grows with "Show 20 more" and an opened card
  const n = view ? newCount(view, page.shown.map((e) => drawnRows({ coins: e.rows }, opened.set.has(e.key)))) : null;
  const groupRead: ListRead = { asOf: view?.asOf ?? 0, paused: held.paused, inUse: held.inUse };
  const line = useRef<HTMLDivElement>(null);
  // the button goes with the cards it showed: the focus stays on the status line it was in, outside the list (focus
  // inside the list would hold its order)
  const take = () => { setView((v) => (v ? takeNew(v, Date.now()) : v)); line.current?.focus({ preventScroll: true }); };
  return (
    <section className="dsc-col" aria-label="New">
      {both && <ColTitle title="New" sub="launched in the last hour" />}
      <div className="dsc-tools">
        <span className="dsc-tool"><span className="dsc-sortk" title="The list's two minimums; change them under Filters">Min {minWords(min, filters)}</span></span>
        <FiltersButton n={activeCount(filters)} open={fOpen} onOpen={() => setFOpen(true)} btnRef={fBtn} />
        {!both && <BuyAmount t={t} />}
      </div>
      {fOpen && <FiltersPanel list="new" f={filters} setF={setFilters} onClose={() => setFOpen(false)} returnFocus={fBtn} tfWords="5 min" newMin={{ min, setMin }} />}
      <div className="dsc-cnt" ref={line} tabIndex={-1}>
        {n && view && !view.off ? <><span className="dsc-cnt-n"><b>{n.n}</b> {n.text}</span>{n.note && <span className="dsc-cnt-u" title={n.note.title}>{n.note.text}</span>}</> : <span className="dsc-cnt-n">{view ? "" : "Reading the list"}</span>}
        {hid && <span className="dfl-hidden"><span className="t"><span className="wd">{hid.text}</span><span className="nr">{hid.short}</span> ·</span><button type="button" className="linkish dsc-link" title={hid.title} onClick={() => setReveal((v) => !v)}>{hid.act}</button></span>}
        <span className="dsc-status" role="status" title={status || undefined}>{status}</span>
        {view && view.waiting.length > 0 && <button type="button" className="dsc-shownew" title="New cards wait here while the list is in use" onClick={take}>{showNew(view.waiting.length)}</button>}
      </div>
      <div ref={top}>
        <div className="dsc-panel" ref={held.areaRef} {...held.areaProps}>
          {view === null ? (
            held.error ? <ErrorBox error="The list could not be loaded." retry={held.retry} details={held.error} /> : <Skel />
          ) : view.off ? <p className="dsc-empty">{NEW_OFF_TEXT}</p> : entries.length === 0 ? <p className="dsc-empty">{emptyNew(view)}</p> : (
            <section className="dsc-sec" aria-label="Coins launched in the last hour, newest first">
              <Table lay={lay} tf="5m">
                {page.shown.map((e) => <Entry key={e.key} e={e} o={o} nar={false} open={opened.set.has(e.key)} onToggle={() => opened.toggle(e.key)} chart={charts.set.has(e.key)} onChart={() => charts.toggle(e.key)} others={opened.set.has(`${e.key}:others`)} onOthers={() => opened.toggle(`${e.key}:others`)} read={groupRead} />)}
              </Table>
              <More rest={page.rest} words={page.rest > 0 ? plural(page.rest, "more card") : ""} onMore={() => setLimit(page.shown.length + PAGE_ENTRIES)} />
            </section>
          )}
        </div>
      </div>
    </section>
  );
}

export default function Discover() {
  useEffect(() => { document.title = "Discover · Spore"; return () => { document.title = "Spore"; }; }, []);
  useTick(AGO_TICK_MS);
  const now = nowS();
  // ?view= and ?tf= name the view and the timeframe: on load a valid one wins over the stored choice, and a change is
  // written back to the address (no history entry per click), so it can be kept or passed on. Written with
  // history.replaceState and the router's own state object, not setParams: to the shell any router navigation is a new
  // page and it scrolls to the top (App.tsx useScrollRestoration), which took the control out from under the finger
  const [params] = useSearchParams();
  const toAddress = (k: "tf" | "view", v: string) => { try { window.history.replaceState(window.history.state, "", prefsUrl(window.location, k, v)); } catch { /* the address is a convenience; the choice is kept in storage */ } };
  const wide = useMediaQuery(BOTH_MEDIA);
  const [choice, setChoice] = useState<DscView>(() => urlView(params.toString()) ?? readPref(store, VIEW_KEY, parseView));
  const setView = (v: DscView) => { setChoice(v); writePref(store, VIEW_KEY, v); toAddress("view", v); };
  const view = viewFor(choice, wide), both = view === "both";
  const [tf, setTfState] = useState<Tf>(() => urlPrefs(params.toString()).tf ?? readPref(store, TF_KEY, parseTf));
  const setTf = (v: Tf) => { setTfState(v); writePref(store, TF_KEY, v); toAddress("tf", v); };
  // the order of a story's rows: market cap or volume, kept in this browser
  const [rowSort, setRowSortState] = useState<RowSort>(() => readPref(store, ROW_SORT_KEY, parseRowSort));
  const setRowSort = (v: RowSort) => { setRowSortState(v); writePref(store, ROW_SORT_KEY, v); };
  // the stories the reader opened and the charts they opened (a chart reads its series once, when opened)
  const opened = useOpenSet(), charts = useOpenSet();
  // each list's last answer, so going back to a list a moment later shows it at once (its next read follows)
  const trendCache: HeldCache<Stories> = useRef(null), newCache: HeldCache<NewCoins> = useRef(null);
  const { stats } = useStats();
  const { connection } = useConnection();
  const toast = useToast();

  // ---- Buy: the map's and coin page's flow (components/useInstantTrade.ts), with the reader's Trade-with choice signing
  const [trade, setTrade] = useState<{ coin: Coin; side: Side; amount?: string } | null>(null);
  const [blocked, setBlocked] = useState<Record<string, { short: string; body: string }>>({});
  const showBlock = useCallback((block: TradeBlock, coin: Coin) => {
    const b = blockText(block, coin);
    // a gap passes once the index holds the coins above: it is said once and the button stays, so the next click checks again
    if (block.kind === "gap") toast.info(`${b.title}. ${b.body}`);
    else setBlocked((m) => ({ ...m, [coin.mint]: { short: b.short, body: b.body } }));
  }, [toast]);
  const { ready, opening, busy, begin, end, alive, settings, hasWallet, run: onInstant } = useInstantTrade({ onTicket: setTrade, onBlocked: showBlock }, { signer: "chosen" });
  // Buy through the ticket (instant trades off, or no wallet yet): it needs the coin's full record; a route check that
  // fails (the RPC) opens it anyway
  const onTrade = useCallback(async (mint: string, amount: string) => {
    if (busy() || !ready()) return;
    begin(mint, "buy");
    try {
      const { coin } = await api.coin(mint, { children: false, trades: false });
      const route = await loadTradeRoute(connection, coin).catch(() => null);
      if (!alive.current) return;
      const block = hardBlock(route);
      if (!block) setTrade({ coin, side: "buy", amount });
      else showBlock(block, coin);
    } catch (e) {
      toast.error(`Could not open the trade: ${errorMessage(e)}`);
    } finally {
      end();
    }
  }, [connection, toast, ready, showBlock, busy, begin, end, alive]);
  // the first buy preset (the amounts are edited in Trade settings)
  const sol = settings.buyPresets[0];
  const t: TradeCtl = { opening, blocked, instant: settings.instant && hasWallet, sol, onInstant, onTrade };
  // nothing read is applied under the open ticket (the row under the pointer must not change), nor while a Buy is
  // under way: an unlock prompt or a slow trade outlasts the 5 s touch hold, and an idle read could then move the row
  // with the busy button to another card
  const frozen = !!trade || !!opening;

  const list = { t, frozen, now, both, opened, charts };
  return (
    <div className={`dsc-page${both ? " wide" : ""}`}>
      <header className="dsc-top">
        <div className="dsc-top-text">
          <h1>Discover</h1>
          <p className="dsc-sub">{VIEW_SUB[view]}</p>
        </div>
        <Seg label="Lists shown" className="dsc-views" items={viewItems(wide)} value={view} onChange={setView} />
      </header>
      {/* each list keeps its own place here, so Trending stays as it is when New joins it */}
      <div className={`dsc-grid${both ? " both" : ""}`}>
        {view !== "new" && <TrendingList key="trending" {...list} tf={tf} setTf={setTf} rowSort={rowSort} setRowSort={setRowSort} cache={trendCache} />}
        {view !== "trending" && <NewList key="new" {...list} cache={newCache} />}
      </div>
      <p className="dsc-note">{FOOT_NOTE} {NARRATIVE_FOOT}</p>
      {trade && <QuickTrade coin={trade.coin} side={trade.side} amount={trade.amount} solUsd={stats?.solUsd ?? null} onClose={() => setTrade(null)} />}
    </div>
  );
}
