// Discover: one list of what is being bought right now (GET /api/stories), in the calm style of the Portfolio page.
// ONE LIST, ONE STYLE: every coin, in a story or not, is the same coin row (CoinRow), and stories and single coins are
// ranked together on one list (a newer server ranks them itself, `rank`: buyers over the chosen timeframe, passing
// stories of the story gate first; lib/discover.ts oneList keeps that order, or ranks an older server's by buyers).
// Every coin the server lists is reachable: the first 20 entries, then "Show 20 more" with what waits behind it
// counted ("12 more stories · 40 more coins"), and under the list the coins the server never grouped (past its cap).
// - ONE CARD for everything (owner's design, Dec 4): a story and a coin alone are the same block, a header, then its
//   rows; they differ only in size (a coin alone holds one row). A story (two or more coin rows of one card): the header keeps the
//   story line ("Subject: what happened", components/DiscoverLine.tsx SubjectLineBlock: a model's summary of the
//   starting post marked "AI", the poster's own words one tap away), its kind ("News", "Meme", "Person", ...) and who
//   it is about ("about Elon Musk", KindTag), the origin (the post or X account, the lead coin's deployer;
//   OriginLine), on the right the attention figure (buyers of the last 5 minutes, or over the timeframe) with the
//   story's last 3 hours as a small shape, and under a hairline the coin count and the chart control.
// - A story's rows are sorted by market cap (a toggle in the bar sorts them by volume over the timeframe; kept in this
//   browser); the top row, the story's runner, carries a thin accent mark. Three rows show; the rest wait behind
//   "+N more coins", which opens in place.
// - A coin alone (a one-coin card, or a loose coin) has the same header: its line at the same size (lib/discover.ts
//   soloCardLine; "<Name>: No story yet" when there is nothing to say), its source line ("From @x's post · 8 min ago",
//   "From its description", the deployer; soloOrigin), its own buyers of the last 5 minutes when its card has no
//   attention record (coinFive), then its one row (the deployer not said again there).
// - Every row says who launched it ("by 7xQa…3fAb · 4 in 24 h"; a coin alone says it once, on its source line), its age, the measured dev and top-10 shares, and its
//   numbers: buyers, market cap and its change, liquidity, volume and txns over the timeframe (a phone keeps buyers,
//   market cap and volume).
// - "N hidden as bot dust · Show": coins left out of the list (a market cap over 100 times the liquidity, or under $5
//   bought a buyer), each with a "Paper cap" or "Tiny buys" chip once shown. A dust coin of a story's name is folded
//   under that story's coin by the server, its copy line saying "paper cap" or "tiny buys".
// - When the server's narrative tagger is paused (`tagging.paused`), one calm line says so: "Story reading is paused
//   (billing); new coins show without a story".
// A title or line is written by a language model: untrusted, drawn as React text, never as markup or in an address. A
// post is what the coins link, picked by their creators and unchecked: the page says who posted and when, never why a
// coin is bought or what it will do.
// Every number follows the timeframe switch (1m / 5m / 30m / 1h, the `tf=` of the read, kept in this browser): each
// window lists the coins bought in it. The sparkline is the last hour.
// Buy shows its amount ("Buy 0.5 SOL"): the first of the trade settings' buy presets (edited in Trade settings, "Edit"
// in the bar), and Buy runs the same instant trade as the map and the coin page (components/useInstantTrade.ts: the
// reader's Trade-with choice signs, a locked trading wallet is asked to unlock, a failed check opens the ticket); with
// instant trades off or no wallet it opens the ticket with the amount filled in. No other signing path.
// Live numbers: the SSE "trade" of the coins on screen moves their price, market cap (flashing once), change and
// sparkline between reads (lib/discover.ts liveMerge); the view is read every 10 s while the tab is visible. Nothing
// moves while the list is in use (a mouse over it, a tap or scroll on it in the last 5 s, or keyboard focus in it):
// stories and rows keep their places and take fresh numbers, a new one is added at the end and one that left stays,
// dimmed ("Moved to another story" when it is listed elsewhere now); the ranking comes back once the page is idle
// (storiesView, oneList). Under an open ticket, or while a Buy is under way, no read is applied.
// Every class here starts with "dsc-" (components/dsc.css; discover.css belongs to the Coins page).
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type Dispatch, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type SetStateAction } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useConnection } from "@solana/wallet-adapter-react";
import { api, errorMessage, pumpUrl, type Coin, type CoinSafety, type CoinSpark, type Stories, type Tf } from "../lib/api";
import {
  AGO_TICK_MS, ALERT_LABEL, ALERT_TITLE, COPIES_TITLE, DISCOVER_POLL_MS, DUST_NOTE, FOOT_NOTE, GRAD_TITLE, LEFT_PILL, LIQ_TITLE, MINT_PREFIX_TITLE, MODEL_NOTE, REGROUPED_PILL, REGROUPED_TITLE,
  ROW_SORTS, ROW_SORT_KEY, RUNNER_TITLE, STORIES_SUB, TFS, TF_KEY, TF_TITLE, THIN_TEXT, THIN_TITLE, TOUCH_HOLD_MS, PAGE_ENTRIES,
  buyLabel, buyersCell, carryLiveStories, chgText, coinSparkLabel, coinSparkPath, copiesOf, copyFacts, dustLine, emptyTrending, entryKind,
  listStatus, liveStories, mintPrefix, moreCoins, moreCounts, nameIfDiffers, narrativesOn, normSym, oneList, pageEntries, pairMix, pairView, parseRowSort, parseTf, pausedLine, prefsUrl, readPref, repeatedSyms, rowAge, safetyChips,
  alsoAboutView, besideOrigin, coinFive, earlierView, closeShrunk, cueShown, originHasDeployer, originParts, showMore, shownStories, soloCardLine, soloOrigin, sparkGeo, storiesView, storyHeader, storyMints, storySplit, subjectLine, tfWords, tradesByMint, txns, ungroupedLine, updatesView, rowTitle, urlPrefs, waveLeadView, waveSubsText, writePref, type WaveLeadView,
  type LiveTrade, type OneEntry, type OneOrder, type OriginPart, type RowSort, type StoriesView, type StoryShown, type SubjectLine,
} from "../lib/discover";
import { count, short, usd } from "../lib/format";
import { chartKeyOf, glance } from "../lib/story-attention";
import StoryChart from "../components/StoryChart";
import { AlsoAbout, CuePill, EarlierLine, KindTag, OriginLine, RowTags, SubjectLineBlock, UpdatesLine } from "../components/DiscoverLine";
import { NARRATIVE_FOOT } from "../lib/narrative";
import { useEvents } from "../lib/events";
import { useStats, useTick } from "../lib/hooks";
import type { InstantSpec } from "../lib/instant-trade";
import { blockText, hardBlock, loadTradeRoute, type TradeBlock } from "../lib/trade-route";
import { openTradeSettings } from "../lib/trader";
import { ErrorBox, Logo, Skeleton, nameOf, sym } from "../components/Bits";
import QuickTrade from "../components/QuickTrade";
import { useToast } from "../components/Toast";
import { useInstantTrade, type Opening } from "../components/useInstantTrade";
import { useWakeAlertSwitch } from "../components/WakeAlerts";
import type { Side } from "../lib/pump";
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
  if (why) return <span className="dsc-why" title={why.body}>{why.short} · <a href={pumpUrl(mint)} target="_blank" rel="noreferrer">pump.fun ↗</a></span>;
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

/// Measured shares of supply; amber at or above the threshold named in each chip's title.
function Safety({ s }: { s: CoinSafety | undefined }) {
  const chips = safetyChips(s);
  if (!chips.length) return null;
  return <span className="dsc-safety">{chips.map((c) => <span key={c.key} className={`dsc-chip${c.amber ? " amber" : ""}${c.pending ? " pending" : ""}`} title={c.title}>{c.text}</span>)}</span>;
}


/// One coin, shared by every list: a table row on a wide screen, the same row without the liquidity and txns cells
/// (marked `dsc-wide`) in a middle-width list, two lines in a narrow list and three in a phone-width one (dsc.css
/// container queries; on a phone the liquidity and txns cells, marked `opt`, are not drawn; volume always is). The logo
/// is 36 px. `dup`: another row of the list has this ticker, so the start of the mint tells them apart; `extra`: the
/// row's own chips (its deployer, copies, why it is dust, a single coin's line); `runner`: the top row of a story (a
/// thin accent mark; `runnerTitle` says by what).
function CoinRow({ c, t, tf, now, extra, dup, runner }: { c: StoryShown; t: TradeCtl; tf: Tf; now: number; extra?: ReactNode; dup?: boolean; runner?: string }) {
  const ch = chgText(c.tf?.chg), x = txns(c.tf), by = buyersCell(c.tf, tf), ag = rowAge(c, now), nm = nameIfDiffers(c), pair = pairView(c);
  // written twice: in the name line, and first on the tags line of a phone-width list (dsc.css shows one of the two).
  // The pair chip ("in $ZEC", what the coin is priced in) is plain text: it sits inside the row's link
  const meta = (
    <>
      {c.graduated === true && <i className="dsc-tag grad" title={GRAD_TITLE}>grad</i>}
      {pair && <span className="dsc-pair" title={pair.title}><Logo src={pair.image} label={pair.tick} size={12} /><span className="dsc-pair-t"><span className="dsc-vh">priced </span>{pair.text}</span></span>}
      <span className="dsc-age" title={ag.title}>{ag.text}</span>
    </>
  );
  return (
    <li className={`dsc-coin${c.left ? " left" : ""}${runner ? " runner" : ""}`} title={rowTitle(c) || undefined}>
      <div className="dsc-coin-main">
        <Link to={coinLink(c.mint)} className="dsc-coin-name" title={nameOf(c)}>
          <Logo src={c.image} label={c.symbol} size={36} />
          <span className="dsc-coin-id">
            <span className="dsc-coin-top">
              {runner && <span className="dsc-vh">{runner}: </span>}
              <b>{sym(c)}</b>
              {dup && <span className="dsc-mintp" title={MINT_PREFIX_TITLE}>{mintPrefix(c.mint)}</span>}
              {nm && <span className="dsc-coin-nm">{nm}</span>}
              <span className="dsc-meta in">{meta}</span>
            </span>
          </span>
        </Link>
        <span className="dsc-coin-tags"><span className="dsc-meta out">{meta}</span>{extra}<Safety s={c.safety} /></span>
      </div>
      <span className="dsc-chart"><PriceSpark s={c.spark} /></span>
      <div className="dsc-nums">
        {/* Buyers first and in the brighter ink: it is what the list is ranked by */}
        <span className="dsc-num lead" title={by.title}><span className="dsc-k">Buyers · {tf} </span><span className="dsc-v">{by.n}</span></span>
        <span className="dsc-num" title={`Market cap; change over ${tfWords(tf)}`}>
          <span className="dsc-k">Mcap · {tf} </span>
          {/* the key restarts the flash on each moving trade; a read without one remounts it plain */}
          <span key={c.flash?.n ?? 0} className={`dsc-v${c.flash ? ` dsc-flash ${c.flash.dir}` : ""}`}>{usd(c.mcapUsd)}</span>
          <span className="dsc-sub2 dsc-mc">
            <span className={ch.tone}>{ch.text}</span>
            {c.thin === true && <><span className="dsc-dot" aria-hidden="true"> · </span><span className="dsc-thin" title={THIN_TITLE}>{THIN_TEXT}<span className="dsc-vh">: market cap over 100 times the liquidity</span></span></>}
          </span>
        </span>
        <span className="dsc-num opt dsc-wide" title={LIQ_TITLE}><span className="dsc-k">Liquidity </span><span className="dsc-v">{usd(c.liqUsd)}</span></span>
        <span className="dsc-num" title={`Volume over ${tfWords(tf)}`}><span className="dsc-k">Vol · {tf} </span><span className="dsc-v">{c.tf ? usd(c.tf.volUsd) : "—"}</span></span>
        {/* buys and sells on one line when they fit (they wrap to two when not), each with a letter and the word for
            screen readers: never told apart by colour alone */}
        <span className="dsc-num opt dsc-wide" title={`Trades over ${tfWords(tf)}: buys (B) and sells (S)`}>
          <span className="dsc-k">Txns · {tf} </span><span className="dsc-v">{x.total}</span>
          <span className="dsc-sub2 dsc-bs">
            <span className="up"><span aria-hidden="true">B </span>{x.buys}<span className="dsc-vh"> buys</span></span>
            <span className="down"><span aria-hidden="true">S </span>{x.sells}<span className="dsc-vh"> sells</span></span>
          </span>
        </span>
      </div>
      {/* a blocked coin's reason takes its own line in a narrow list, so the numbers keep their width */}
      <span className={`dsc-act${t.blocked[c.mint] ? " blocked" : ""}`}><Buy mint={c.mint} label={sym(c)} t={t} /></span>
    </li>
  );
}

/// The column names over the rows (the cells carry their own names for screen readers and narrow lists). Each names
/// the timeframe its numbers are over.
function Cols({ tf }: { tf: Tf }) {
  return (
    <div className="dsc-cols" aria-hidden="true">
      <span>Coin</span><span>Last hour</span><span>Buyers · {tf}</span><span>Mcap · {tf}</span><span className="opt dsc-wide">Liquidity</span><span>Volume · {tf}</span><span className="opt dsc-wide">Txns · {tf}</span><span />
    </div>
  );
}

/// `kindNews`: the server's KIND_NEWS=on (StoriesView.kindNews): "News" from a headline's `line.news` alone (entryKind)
type RowOpts = { t: TradeCtl; tf: Tf; now: number; dups: ReadonlySet<string>; sort: RowSort; kindNews?: boolean };
/// One coin row and, under it, the coins folded into it (same ticker and image, or a dust coin of the story's name),
/// one line each. A plain row: the story is said once, in its card's header. `runner`: the story's top row; `noDep`:
/// the header's source line already names its deployer (a coin alone).
function RowAndCopies({ r, o, runner, noDep }: { r: StoryShown; o: RowOpts; runner?: boolean; noDep?: boolean }) {
  return (
    <>
      <CoinRow c={r} t={o.t} tf={o.tf} now={o.now} dup={o.dups.has(normSym(r.symbol))} runner={runner ? RUNNER_TITLE[o.sort] : undefined} extra={<RowTags r={r} noDep={noDep} />} />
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

/// The rows of a plain list (the dust): each coin and its folded copies.
function Rows({ rows, o }: { rows: readonly StoryShown[]; o: RowOpts }) {
  return <>{rows.map((r) => <Fragment key={r.mint}><RowAndCopies r={r} o={o} /></Fragment>)}</>;
}

/// The header sparkline's drawing box (CSS stretches it).
const SPARK_W = 128, SPARK_H = 32;

/// The attention figure at a header's right: a number, big (the buyers of the last 5 minutes of a story with an
/// attention record, a coin alone's own buyers of the last 5 minutes, or the buyers over the timeframe), what it counts
/// under it, and the story's last 3 hours as a small shape when there is a series. The small shape is itself the control
/// that opens the card's chart when it has one (the owner, Dec 4: a "Chart" link on its own line wasted a card's height;
/// the shape says "there is a chart" already), so no line of the card is spent on it.
function HeadAtt({ num, label, title, sp, chart }: { num: string; label: string; title: string; sp: ReturnType<typeof sparkGeo>; chart?: { open: boolean; id: string; onChart: () => void } | null }) {
  const shape = sp && (
    <>
      <svg viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none" aria-hidden="true"><path className="a" d={sp.area} /><path className="l" d={sp.line} vectorEffect="non-scaling-stroke" /></svg>
      <span aria-hidden="true"><em>3 h ago</em><em>{chart ? (chart.open ? "hide chart" : "chart ›") : "now"}</em></span>
    </>
  );
  return (
    <div className="dsc-hx-att">
      <div className="dsc-hx-num" title={title}>
        <b>{num}</b><span>{label}</span>
      </div>
      {shape
        ? (chart
          ? <button type="button" className="dsc-hx-sp dsc-hx-spb" aria-expanded={chart.open} aria-controls={chart.id} aria-label={chart.open ? "Hide the chart" : "Open the chart of the last 3 hours"} title={chart.open ? "Hide the chart" : "Open the chart"} onClick={chart.onChart}>{shape}</button>
          : <div className="dsc-hx-sp" aria-hidden="true">{shape}</div>)
        // a chart but no shape yet (a series too short to draw): the word alone, beside the number, still no line of its own
        : chart && <button type="button" className="linkish dsc-link dsc-hx-chart" aria-expanded={chart.open} aria-controls={chart.id} onClick={chart.onChart}>{chart.open ? "Hide chart" : "Chart"}</button>}
    </div>
  );
}

/// A wave card's source line when no post is about the wave (lib/discover.ts waveLeadView): "Most bought: <Name> ($SYM)"
/// (the name opens the coin's page) · "<that coin's own line>" (titled as the coin's, not the wave's) · when its first
/// and newest coins launched. Text nodes only.
function WaveLead({ v }: { v: WaveLeadView }) {
  return (
    <p className="dsc-origin dsc-wave-lead">
      <span className="dsc-or-source">Most bought: <Link to={coinLink(v.mint)} title="Open this coin">{v.name}</Link>{v.tick && ` (${v.tick})`}</span>
      {v.line && <span className="dsc-wl-line"><span className="dsc-dot" aria-hidden="true"> · </span><q title={v.lineTitle ?? undefined}>{v.line}</q></span>}
      {v.when && <span className="dsc-wl-when"><span className="dsc-dot" aria-hidden="true"> · </span>{v.when}</span>}
    </p>
  );
}

/// One entry of the list: ONE CARD for everything (the owner's design, Dec 4: a story and a single coin differ only in
/// size). A contained block with a header (not a control): the "Subject: what happened" line (SubjectLineBlock, key
/// points underlined), under it the source line (OriginLine: whose post and how old, the coin's own text, the deployer),
/// on the right the buyers of the last 5 minutes, big, with the last 3 hours as a small shape when there is a series;
/// then its rows. A story of several coins: its first three rows (the top one its runner), "+N more coins", which opens
/// the rest in place, and the count under a hairline. A coin alone (a one-coin card or a loose row): one row, no runner,
/// no "+N more", no facts line; its line is soloCardLine ("<Name>: No story yet" when there is nothing to say), the
/// deployer said once (on the source line, not again on the row). Either way the chart opens from the small shape on the
/// right, when the card has a series (no line of its own). `nar`: narratives are shown. `onPage` / `goTo`: whether a card (by key) is drawn on the page, and scroll to
/// it ("Also about ...").
function Entry({ e, o, nar, open, onToggle, chart, onChart, onPage, goTo }: { e: OneEntry; o: RowOpts; nar: boolean; open: boolean; onToggle: () => void; chart: boolean; onChart: () => void; onPage: (key: string) => boolean; goTo: (key: string) => void }) {
  const id = useId(), chartId = useId();
  const one = !e.head;
  const r0 = e.rows[0];
  if (!r0) return null;
  const h = storyHeader(e, o.now, nar);
  // story attention (a newer server): the buyers of the last 5 minutes and the last 3 hours as a shape, and the control
  // that opens the chart (lib/story-attention.ts); a subject block has no attention record of its own yet
  const g = glance(e.card?.attention, o.now);
  const subj = !!e.card?.subject;
  const five = !!(g && e.card && !subj);
  // the header's parts: the line with its kind beside it, its source line. A coin alone: its own line and the source of
  // that coin (another coin's facts left out); a story: its card's line and origin
  let SL: SubjectLine | null, origin: OriginPart[] | null;
  // a wave card with no post about the wave (WAVE_HEADER=on): its most-bought coin where the source line sits, in place
  // of the origin line (whose facts are that coin's, not the wave's)
  const wl = one ? null : waveLeadView(e.card, o.now);
  if (one) {
    const L = soloCardLine(e.card, r0, o.now, nar, e.card ? e.coinsN : 1);
    origin = soloOrigin(e.card, r0, L, o.now);
    SL = besideOrigin(L, origin);
  } else {
    origin = wl ? null : originParts(e.card?.origin, o.now, { group: true, post: e.card?.post ?? null });
    const SL0 = subjectLine(e.card, o.now, nar, { coinsN: e.coinsN });
    SL = SL0 ? besideOrigin(SL0, origin) : null;
  }
  // with the server's KIND_NEWS=on "News" comes from the headline itself, never from a narrative kind alone
  const k = one ? entryKind(e.card, r0, o.kindNews) : entryKind(e.card, null, o.kindNews);
  // a coin alone that left the read (its card, or the row itself): the card says so once, in its header, and is dimmed
  // as a whole (the row is not dimmed a second time)
  const left = e.left || (one && r0.left === true);
  const moved = one && r0.left === true ? r0.moved === true : e.moved;
  const label = one ? `${SL!.subject} (${sym(r0)})` : h.kind === "narrative" ? `Story: ${h.title}` : h.kind === "post" ? `${h.title} ${h.sub}` : h.title;
  // the chart reads the card's series; a card with none (led by a story link alone), and a loose coin, have no chart
  const ck = five && e.card ? chartKeyOf(e.card) : null;
  const sp = sparkGeo(e.card?.attention?.spark, SPARK_W, SPARK_H);
  // the big figure: a coin alone, its own 5 minutes (the buyers its row shows; the card's attention record can lag behind
  // it: a coin with 43 buyers read "0 buyers"), else the record's; a story, the card's 5 minutes; else the timeframe's
  const c5 = one ? coinFive(r0) : null;
  const tfTitle = one ? `Wallets that bought this coin over ${tfWords(o.tf)}` : e.distinct ? `Wallets that bought over ${tfWords(o.tf)}, each counted once across the coins of this story` : `Buyers over ${tfWords(o.tf)}, added up over the coins of this story`;
  const att = c5 ? { num: c5.buyers, label: c5.label, title: c5.title }
    : five ? { num: g!.buyers, label: g!.buyersLabel, title: g!.buyersTitle }
    : { num: h.total, label: `${h.unit} · ${tfWords(o.tf)}`, title: tfTitle };
  // the one "why now" pill (a server with STORY_CUES=on; absent otherwise, so nothing changes): none on a card that
  // left the read (its own pill says so); a News pill only on a line that opens (a touch screen reads its note there);
  // with an Update or Back pill the update line says only "12 updates · story since Nov 21", so the age is said once; a
  // News pill hides the kind chip's own "News"
  const cue = cueShown(e.card?.cue, o.now, { left, line: SL });
  const upd = updatesView(e.card?.updates, o.now, { compact: cue?.pill === "update" || cue?.pill === "back" });
  const hideWord = cue?.pill === "news" && k?.text === "News";
  // story updates and the other stories about the same subject (a server with NARRATIVE_UPDATES=on; absent otherwise)
  const also = alsoAboutView(e.card?.alsoAbout, k?.about);
  // the card's old post, when its new coins lead instead (a newer server; absent otherwise)
  const earlier = earlierView(e.card?.earlier, o.now);
  const leftPill = left ? <span className="dsc-pill sm st-left" title={moved ? REGROUPED_TITLE : one ? "The server stopped listing this coin; it goes once the page is idle" : "The server stopped listing this story; it goes once the page is idle"}>{moved ? REGROUPED_PILL : LEFT_PILL}</span> : null;
  const { shown, more } = one ? { shown: [left && r0.left ? { ...r0, left: false } : r0], more: 0 } : storySplit(e.rows, open);
  // a story's facts under a hairline: its timeframe's buyers (unless that is the big figure's own 5 minutes) and its
  // count; a coin alone's row already says its numbers, so it has no facts line at all. The chart control is the small
  // shape on the right (HeadAtt), never a line of its own (the owner, Dec 4: no height wasted). After the count, what
  // the story's coins are priced in when any has a pair ("all priced in $ZEC", "2 in $ZEC · 3 in SOL"); a coin alone
  // says its pair on its row
  const mix = one ? null : pairMix(e.rows);
  // a wave card (a server with WAVE_CARDS=on): the hot tags nested in its tag, with their coins
  const subs = one ? null : waveSubsText(e.card?.wave);
  const subsTitle = e.card?.wave?.also?.length
    ? "Topic tags of this wave's coins, with how many coins carry each (a model's reading of each coin)"
    : "Topic tags inside this wave, with how many of its coins carry each (a model's reading of each coin)";
  const facts = one ? null : (
    <div className="dsc-hx-facts">
      {five && (o.tf !== "5m" || h.total !== g!.buyers) && <span title={tfTitle}><b>{h.total}</b> {h.unit} · {tfWords(o.tf)}</span>}
      <span>{h.count}</span>
      {mix && <span title="What the coins of this story are priced in: a coin priced in another token moves with it">{mix}</span>}
      {subs && <span title={subsTitle}>{subs}</span>}
    </div>
  );
  const chartCtl = ck ? { open: chart, id: chartId, onChart } : null;
  return (
    // "bare": a coin alone with no shape and no chart, whose big figure is exactly its row's own buyers again (the 5-minute
    // timeframe, no copies folded in); a phone (where the row shows its buyers under it) drops the figure instead of
    // spending a line on it twice
    <li className={`dsc-story${one ? " one" : ""}${one && !sp && !chartCtl && c5 && o.tf === "5m" && !r0.copies?.length ? " bare" : ""}${left ? " left" : ""}`} data-entry={e.key}>
      {/* the header: the line (who or what, and why the coins exist; SubjectLineBlock) with its kind and who it is about,
          under it the source line (post, the coin's own text or account, deployer); on the right the buyers, big, and
          the last 3 hours as a small shape; a story's count and the chart control under a hairline. */}
      <div className="dsc-hx">
        <div className="dsc-hx-main">
          {SL
            ? <SubjectLineBlock L={SL} bare={!!origin?.length || !!wl} pill={<>{leftPill}<KindTag k={k} subject={SL.subject} hideWord={hideWord} /><CuePill c={cue} /></>} foot={cue?.pill === "news" ? cue.title : undefined} />
            : (leftPill || k || cue) && <p className="dsc-hx-kind">{leftPill}<KindTag k={k} hideWord={hideWord} /><CuePill c={cue} /></p>}
          {wl ? <WaveLead v={wl} /> : <OriginLine parts={origin} />}
          <EarlierLine e={earlier} />
          <UpdatesLine u={upd} />
          <AlsoAbout items={also} has={(key) => key !== e.card?.key && onPage(key)} go={goTo} />
        </div>
        <HeadAtt num={att.num} label={att.label} title={att.title} sp={sp} chart={chartCtl} />
        {facts}
      </div>
      {ck && chart && <div id={chartId}><StoryChart storyKey={ck} postAt={e.card?.post?.at ?? null} label={label} marks={upd ? upd.items.map((x) => x.at) : undefined} /></div>}
      <ul id={id} className="dsc-st-rows" aria-label={one ? `The coin of ${label}` : `Coins of ${label}`}>
        {shown.map((r, i) => <Fragment key={r.mint}><RowAndCopies r={r} o={o} runner={!one && i === 0 && !r.left} noDep={one && originHasDeployer(origin)} /></Fragment>)}
      </ul>
      {more > 0 && (
        <p className="dsc-st-more">
          <button type="button" className="linkish dsc-link" aria-expanded={open} aria-controls={id} onClick={onToggle}>{moreCoins(more, open)}</button>
        </p>
      )}
    </li>
  );
}


function AlertButton() {
  const { ui, toggle } = useWakeAlertSwitch();
  const live = ui === "on" || ui === "off";
  return (
    <button type="button" className={`btn sm ${ui === "on" ? "soft" : "ghost"} dsc-alert`} aria-pressed={ui === "on"} disabled={!live} title={ALERT_TITLE[ui]} onClick={toggle}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
      {/* the words in their own box, so a phone's header can cut them with an ellipsis (the title says them in full) */}
      <span className="dsc-alert-t">{ALERT_LABEL[ui]}</span>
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
function Seg<K extends string>({ label, items, value, onChange }: { label: string; items: readonly { key: K; text: string; title: string }[]; value: K; onChange: (k: K) => void }) {
  return (
    <div className="dsc-seg" role="radiogroup" aria-label={label} onKeyDown={roveKeys(items.map((x) => x.key), value, onChange)}>
      {items.map((x) => <button key={x.key} type="button" role="radio" aria-checked={x.key === value} tabIndex={x.key === value ? 0 : -1} className={x.key === value ? "on" : ""} title={x.title} onClick={() => onChange(x.key)}>{x.text}</button>)}
    </div>
  );
}

// ---- the view, read every 10 s and held while in use

type Held<S> = {
  state: S | null; setState: Dispatch<SetStateAction<S | null>>; error: string | null; stale: boolean; retry: () => void;
  /// the key the state on screen was read for (the timeframe its numbers and labels belong to)
  shownKey: string | null;
  /// the last read was applied with the order held
  paused: boolean;
  areaRef: (el: HTMLDivElement | null) => void;
  areaProps: { onPointerEnter: (e: ReactPointerEvent) => void; onPointerDown: (e: ReactPointerEvent) => void; onPointerLeave: (e: ReactPointerEvent) => void; onBlur: (e: ReactFocusEvent<HTMLDivElement>) => void };
};
/// `key` names what is read (the timeframe): a state of another key is `stale` (dimmed) until the first read of this
/// one. `merge` gets what is on screen, whether the order is held, and when the read's answer arrived (ms, this
/// browser's clock), for the live prices.
function useHeld<B, S>(key: string, read: () => Promise<B>, merge: (b: B, was: S | null, hold: boolean, readAt: number) => S, frozen: boolean): Held<S> {
  const [state, setState] = useState<S | null>(null);
  const stateRef = useRef(state); stateRef.current = state;
  const [error, setError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const readRef = useRef(read); readRef.current = read;
  const mergeRef = useRef(merge); mergeRef.current = merge;
  const frozenRef = useRef(frozen); frozenRef.current = frozen;
  const [paused, setPaused] = useState(false);
  // a mouse over the lists; a finger gives no hover (pointerleave follows every tap), so a touch or pen holds them
  // for TOUCH_HOLD_MS after its last pointerdown there (a tap, or the start of a scroll), and a timer settles it after
  const over = useRef(false);
  const touchedAt = useRef(0);
  const touchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const areaEl = useRef<HTMLDivElement | null>(null);
  const areaRef = useCallback((el: HTMLDivElement | null) => { areaEl.current = el; if (!el) over.current = false; }, []);
  // only keyboard focus counts (a clicked button keeps focus on Windows, which would hold the order for good)
  const held = () => over.current || Date.now() - touchedAt.current < TOUCH_HOLD_MS || !!areaEl.current?.querySelector(":focus-visible");
  // the latest answer, with the key it was read for and when it arrived
  const lastBody = useRef<{ d: B; key: string; at: number } | null>(null);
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
    let alive = true, busy = false, last = 0;
    const load = () => {
      if (busy || document.hidden || frozenRef.current) return;
      busy = true;
      readRef.current().then((d) => {
        if (!alive) return;
        const at = Date.now();
        last = at; lastBody.current = { d, key, at };
        setError(null);
        // the ticket opened while this read was under way: kept for settle, not applied under it
        if (frozenRef.current) return;
        const hold = held() && stateRef.current !== null;
        setPaused(hold);
        setState((was) => mergeRef.current(d, was, hold, at));
        setLoadedKey(key);
      }, (e) => { if (alive) setError(errorMessage(e)); }).finally(() => { busy = false; });
    };
    load();
    const timer = setInterval(load, DISCOVER_POLL_MS);
    // back on the tab: read at once when the view on screen is older than one interval
    const onVisible = () => { if (!document.hidden && Date.now() - last >= DISCOVER_POLL_MS) load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nonce]);
  const retry = useCallback(() => { setError(null); setNonce((n) => n + 1); }, []);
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
  return { state, setState, error, stale: state !== null && loadedKey !== key, retry, shownKey: loadedKey, paused, areaRef, areaProps };
}

const Skel = ({ n = 3 }: { n?: number }) => (
  <ul className="dsc-list" aria-busy="true" aria-label="Loading the list">{Array.from({ length: n }, (_, i) => (
    <li key={i} className="dsc-card dsc-skel"><div className="dsc-skel-head"><Skeleton h={36} w={36} r={999} /><span><Skeleton h={14} w={`${40 - i * 6}%`} /><Skeleton h={10} w={`${64 - i * 8}%`} /></span></div><Skeleton h={10} /><Skeleton h={10} w="80%" /></li>
  ))}</ul>
);

export default function Discover() {
  useEffect(() => { document.title = "Discover · Spore"; return () => { document.title = "Spore"; }; }, []);
  useTick(AGO_TICK_MS);
  const now = nowS();
  // ?tf= names the timeframe: on load a valid one wins over the stored choice, and a change is written back to the
  // address (no history entry per click), so it can be kept or passed on. Written with history.replaceState and the
  // router's own state object, not setParams: to the shell any router navigation is a new page and it scrolls to the
  // top (App.tsx useScrollRestoration), which took the timeframe out from under the finger
  const [params] = useSearchParams();
  const [tf, setTfState] = useState<Tf>(() => urlPrefs(params.toString()).tf ?? readPref(store, TF_KEY, parseTf));
  // the order of a story's rows: market cap or volume, kept in this browser
  const [rowSort, setRowSortState] = useState<RowSort>(() => readPref(store, ROW_SORT_KEY, parseRowSort));
  const setTf = (v: Tf) => {
    setTfState(v); writePref(store, TF_KEY, v);
    try { window.history.replaceState(window.history.state, "", prefsUrl(window.location, "tf", v)); } catch { /* the address is a convenience; the choice is kept in storage */ }
  };
  const setRowSort = (v: RowSort) => { setRowSortState(v); writePref(store, ROW_SORT_KEY, v); };
  // the stories the reader opened (by card key, so they stay open over the reads), and whether the dust is shown
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) => setOpened((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  // the stories whose chart the reader opened (by entry key; a chart reads its series once, when opened)
  const [charts, setCharts] = useState<ReadonlySet<string>>(() => new Set());
  const toggleChart = (key: string) => setCharts((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const [showDust, setShowDust] = useState(false);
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

  // ---- the view
  // the list's floors as the server applied them, with the timeframe they are for (the empty line's words)
  const [meta, setMeta] = useState<{ tf: Tf; floor?: number; candidates?: number } | null>(null);
  // a live price is carried over a read by when it arrived against when the read arrived (one clock, this browser's)
  const merge = useCallback((d: Stories, was: StoriesView | null, hold: boolean, readAt: number) => carryLiveStories(storiesView(d, was, hold), was, readAt), []);
  const held = useHeld<Stories, StoriesView>(tf, () => api.stories(tf).then((d) => { setMeta({ tf, floor: d.floor, candidates: d.candidates }); return d; }), merge, frozen);
  const view = held.state;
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
  // a story opened, then cut by a read to the rows always shown, is closed again: grown back later it shows three
  // rows and "+N more coins", not everything at once. A story off this list (another page, one read) stays open.
  useEffect(() => {
    if (!list) return;
    setOpened((s) => closeShrunk(s, list));
  }, [list]);
  // the entries shown: the first PAGE_ENTRIES, and PAGE_ENTRIES more a click; back to one page on another timeframe
  const [limit, setLimit] = useState(PAGE_ENTRIES);
  useEffect(() => { setLimit(PAGE_ENTRIES); }, [tf]);

  // ---- live numbers: the trades of the coins on screen, applied in batches
  const mints = useMemo(() => storyMints(view, showDust), [view, showDust]);
  const mintsRef = useRef(mints); mintsRef.current = mints;
  const queue = useRef<LiveTrade[]>([]);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const setView = held.setState;
  const flush = useCallback(() => {
    flushTimer.current = undefined;
    const q = queue.current;
    queue.current = [];
    if (!q.length) return;
    const by = tradesByMint(q);
    setView((v) => (v ? liveStories(v, by) : v));
  }, [setView]);
  useEvents({
    trade: (tr) => {
      if (!mintsRef.current.has(tr.mint) || !(typeof tr.priceUsd === "number" && tr.priceUsd > 0)) return;
      if (queue.current.length >= LIVE_QUEUE_MAX) queue.current.shift();
      queue.current.push({ mint: tr.mint, time: tr.time, priceUsd: tr.priceUsd, at: Date.now() });
      if (flushTimer.current === undefined) flushTimer.current = setTimeout(flush, LIVE_FLUSH_MS);
    },
  }, mints.size > 0);
  useEffect(() => () => clearTimeout(flushTimer.current), []);

  const tfItems = TFS.map((k) => ({ key: k, text: k, title: TF_TITLE[k] }));

  // while the first read of a new timeframe is under way the rows still hold the last one's numbers: they keep its
  // labels (dimmed), and a read that fails says so with a retry instead of leaving them under the new labels silently
  const shownTf = held.stale ? parseTf(held.shownKey) : tf;
  const status = listStatus({ error: held.error, hasRows: view !== null, paused: held.paused, stale: held.stale });
  const m = meta && meta.tf === shownTf ? meta : null;
  const page = pageEntries(list ?? [], limit);
  const rest = useMemo(() => moreCounts((list ?? []).slice(page.shown.length)), [list, page.shown.length]);
  const ungrouped = view ? ungroupedLine(view.hiddenRows, shownTf) : null;
  const pause = pausedLine(view?.paused, now);
  // a ticker repeated anywhere on the page shows the start of its mint
  const dups = useMemo(() => repeatedSyms(page.shown.flatMap((e) => e.rows)), [page.shown]);
  const o: RowOpts = { t, tf: shownTf, now, dups, sort: rowSort, kindNews: view?.kindNews === true };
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
  const body = view === null || shown === null ? (
    held.error ? <ErrorBox error="The list could not be loaded." retry={held.retry} details={held.error} /> : <Skel />
  ) : (
    <>
      {held.stale && held.error && (
        <p className="dsc-stale-err" role="status" title={held.error}>
          Could not load the {tf} numbers; the dimmed rows show {shownTf}. <button type="button" className="linkish dsc-link" onClick={held.retry}>Retry</button>
        </p>
      )}
      {shown.total === 0 && <p className="dsc-empty">{emptyTrending(shownTf, m?.floor, m?.candidates)}</p>}
      {page.shown.length > 0 && (
        <section className="dsc-sec" aria-label={`Stories and coins, most buyers over ${tfWords(shownTf)} first`}>
          <div className="dsc-card dsc-trend">
            <div className="dsc-coins">
              <Cols tf={shownTf} />
              <ul className="dsc-one">
                {page.shown.map((e) => <Entry key={e.key} e={e} o={o} nar={nar} open={opened.has(e.key)} onToggle={() => toggle(e.key)} chart={charts.has(e.key)} onChart={() => toggleChart(e.key)} onPage={onPage} goTo={goTo} />)}
              </ul>
            </div>
          </div>
          {page.rest > 0 && (
            <p className="dsc-page-more">
              <button type="button" className="btn sm ghost" onClick={() => setLimit(page.shown.length + PAGE_ENTRIES)}>{showMore(page.rest)}</button>
              {rest && <span className="dsc-page-n">{rest}</span>}
            </p>
          )}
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
              {shown.dust.length > 0 && (
                <div className="dsc-card dsc-trend">
                  <div className="dsc-coins"><Cols tf={shownTf} /><ul><Rows rows={shown.dust} o={o} /></ul></div>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </>
  );

  return (
    <div className="dsc-page">
      <header className="dsc-top">
        <div className="dsc-top-text">
          <h1>Discover</h1>
          <p className="dsc-sub">{STORIES_SUB}</p>
        </div>
        <span className="dsc-top-r">
          <Link to="/timeline" className="dsc-link" title="Every story Spore recorded, by when it started">Story timeline</Link>
          <AlertButton />
        </span>
      </header>
      <div className="dsc-bar">
        <div className="dsc-bar-l">
          <span className="dsc-sortl">
            <span className="dsc-sortk" aria-hidden="true">Coins by</span>
            <Seg label="Order a story's coins by" items={ROW_SORTS} value={rowSort} onChange={setRowSort} />
          </span>
          {/* one quiet word: the order is held while the page is in use, or a poll failed. Cut, never wrapped, so it
              cannot push the bar or the lists */}
          <span className="dsc-status" role="status" title={status || undefined}>{status}</span>
        </div>
        <div className="dsc-ctl">
          <Seg label="Timeframe" items={tfItems} value={tf} onChange={setTf} />
          <span className="dsc-slots">
            <b className="dsc-amt" title={t.instant ? "Buy trades this amount at once" : "Buy opens the trade with this amount filled in"}>{sol} SOL</b>
            <button type="button" className="linkish dsc-link" title="Change the buy amount in Trade settings" onClick={() => openTradeSettings()}>Edit</button>
          </span>
        </div>
      </div>
      {/* the narrative tagger is paused: one calm line, no alarm */}
      {pause && <p className="dsc-paused" title={pause.title}>{pause.text}</p>}
      <div className={`dsc-panel${held.stale ? " stale" : ""}`} aria-busy={held.stale || undefined} ref={held.areaRef} {...held.areaProps}>
        {body}
      </div>
      <p className="dsc-note">{FOOT_NOTE} {NARRATIVE_FOOT}{nar ? ` ${MODEL_NOTE}` : ""}</p>
      {trade && <QuickTrade coin={trade.coin} side={trade.side} amount={trade.amount} solUsd={stats?.solUsd ?? null} onClose={() => setTrade(null)} />}
    </div>
  );
}
