// The same-name coins of a New card (a server with GROUP_ROWS=on; lib/discover-group.ts has every word and rule): the lead's
// second line (GroupLineButton), the one slim row under it (SlimRow), and the footer with "Show all N" and the list it opens
// (GroupRest, GroupList). The second line of a row is a button: pointing at it, focusing it or pressing it says the same facts in full
// sentences (Detail: a panel beside it, on a phone a sheet from the bottom). Everything else of a slim row is the link to the
// coin's page; only the lead has a Buy. No wallet and no trade here. Every class starts with "dsc-" (components/dsc.css);
// every text is outside text: React text nodes only. The pragma is for the tests (see DiscoverLine.tsx).
/** @jsxRuntime automatic */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { GROUP_TAG, OLD_OPENED_TEXT, OPENED_TEXT, STORY_OPENED_TEXT, TICK_OPENED_TEXT, tagLabel, tagText, type DetailLine, type FeeIcon, type GroupFoot, type GroupLine, type OpenedTick, type PairSlot, type SlimView, type TickView } from "../lib/discover-group";
import { logoSrc } from "../lib/discover-new";
import { useDialog } from "../lib/dialog";
import { Logo } from "./Bits";

const ICON: Record<FeeIcon, ReactNode> = {
  creator: <><circle cx="8" cy="5.2" r="2.9" /><path d="M2.6 14c.5-3 2.6-4.3 5.4-4.3s4.9 1.3 5.4 4.3" /></>,
  holders: <><circle cx="5.8" cy="5.6" r="2.5" /><path d="M1 13.6c.4-2.7 2.2-3.8 4.8-3.8s4.4 1.1 4.8 3.8M10.6 3.3a2.5 2.5 0 0 1 0 4.6M12.7 10.1c1.3.6 2 1.8 2.3 3.5" /></>,
  github: <path fill="currentColor" stroke="none" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />,
  charity: <path d="M8 13.8S1.9 10.3 1.9 6A3.2 3.2 0 0 1 8 4.7 3.2 3.2 0 0 1 14.1 6C14.1 10.3 8 13.8 8 13.8z" />,
  other: <><rect x="1.7" y="3.8" width="12.6" height="9.4" rx="2" /><path d="M14.3 7h-3.1a1.5 1.5 0 0 0 0 3h3.1" /></>,
  split: <path d="M8 14.2V9.4L3.6 5.8V2M8 9.4l4.4-3.6V2" />,
  unread: <circle cx="8" cy="8" r="5.8" strokeDasharray="2.9 3.17" />,
};
/// A same-ticker row's link (SAME_TICKER).
const LINK = <path d="M6.6 9.4a3 3 0 0 0 4.2 0l2.1-2.1a3 3 0 0 0-4.2-4.2l-.9.9M9.4 6.6a3 3 0 0 0-4.2 0L3.1 8.7a3 3 0 0 0 4.2 4.2l.9-.9" />;
const FeeMark = ({ icon, title }: { icon: FeeIcon; title?: string }) => (
  <span className="dsc-g-ic" aria-hidden="true" title={title}><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{ICON[icon]}</svg></span>
);
/// The pair's round logo; a letter when it has none.
const PairMark = ({ p, size, title }: { p: PairSlot; size: number; title?: string }) => (
  <span className="dsc-g-pl" aria-hidden="true" title={title}>
    {p.mint === null
      ? <svg viewBox="0 0 16 16" width={size} height={size}><circle cx="8" cy="8" r="8" fill="#000" /><path d="M5.6 4.2h7L11 6H4z" fill="#14f195" /><path d="M4 7.1h7L12.6 8.9h-7z" fill="#6fa8e0" /><path d="M5.6 10h7L11 11.8H4z" fill="#9945ff" /></svg>
      : <Logo src={logoSrc(p.image, size)} label={p.text} size={size} style={{ borderRadius: "50%" }} />}
  </span>
);
/// The pair on a coin's picture, when its place on the line is taken by "62% from 3 wallets".
export const PairBadge = ({ p, size }: { p: PairSlot | null; size: number }) => (p ? <span className="dsc-g-bdg"><PairMark p={p} size={size} title={`Priced in ${p.text}`} /></span> : null);

// ---- the detail panel

const SHEET = "(max-width: 560px)", OPEN_MS = 160, SWAP_MS = 60, CLOSE_MS = 120;
const isSheet = (): boolean => typeof window !== "undefined" && window.matchMedia?.(SHEET).matches === true;
/// The one panel open now: opening another closes it, and pointing at something else leaves a pinned one open.
let current: { close: () => void; pinned: boolean } | null = null;

/// A button whose panel (`body`) opens on hover, on keyboard focus, or pinned by a press; Escape, a scroll, or a press
/// elsewhere closes it. On a phone a tap opens it as a sheet with a Close button (lib/dialog.ts keeps the keys and gives the
/// focus back). `children` are told whether it is open, so their native titles do not show over it.
function Detail({ className, label, name, body, children }: { className: string; label?: string; name: string; body: ReactNode; children: (open: boolean) => ReactNode }) {
  const [open, setOpen] = useState<"tip" | "sheet" | null>(null);
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null), tip = useRef<HTMLDivElement>(null), closeBtn = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const me = useRef<{ close: () => void; pinned: boolean } | null>(null);
  const openedAt = useRef(0);
  const close = useCallback(() => { clearTimeout(timer.current); if (current === me.current) current = null; me.current = null; setOpen(null); }, []);
  const show = (pinned: boolean) => {
    clearTimeout(timer.current);
    if (current && current !== me.current) current.close();
    if (!me.current) openedAt.current = Date.now();
    me.current = current = { close, pinned };
    setOpen(isSheet() ? "sheet" : "tip");
  };
  const later = (fn: () => void, ms: number) => { clearTimeout(timer.current); timer.current = setTimeout(fn, ms); };
  const leave = () => { if (me.current?.pinned) clearTimeout(timer.current); else later(close, CLOSE_MS); };
  useEffect(() => () => { clearTimeout(timer.current); if (current === me.current) current = null; }, []);
  // under the line, above it near the window's end; placed again on every render, since a read can change its words
  const place = () => {
    const b = btn.current?.getBoundingClientRect(), t = tip.current;
    if (!b || !t) return;
    const under = b.bottom + 6 + t.offsetHeight <= window.innerHeight || b.top - 6 - t.offsetHeight < 0;
    t.style.left = `${Math.max(8, Math.min(b.left - 12, document.documentElement.clientWidth - t.offsetWidth - 8))}px`;
    t.style.top = `${under ? b.bottom + 6 : b.top - 6 - t.offsetHeight}px`;
  };
  useEffect(() => {
    if (open !== "tip") return;
    const inside = (t: EventTarget | null) => t instanceof Node && (btn.current?.contains(t) || tip.current?.contains(t));
    const away = (e: Event) => { if (!inside(e.target)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    // the scroll that brings a focused button into view is not the reader scrolling away
    const scroll = (e: Event) => { if (Date.now() - openedAt.current < 250) place(); else if (!tip.current?.contains(e.target as Node)) close(); };
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("scroll", scroll, { passive: true, capture: true });
    window.addEventListener("resize", close);
    return () => { document.removeEventListener("pointerdown", away, true); window.removeEventListener("keydown", key, true); window.removeEventListener("scroll", scroll, { capture: true }); window.removeEventListener("resize", close); };
  }, [open, close]);
  useLayoutEffect(() => { if (open === "tip") place(); });
  const sheet = useDialog<HTMLDivElement>(open === "sheet", close, { initialFocus: closeBtn, returnFocus: btn });
  return (
    <>
      <button ref={btn} type="button" className={`dsc-g-d ${className}`} aria-label={label} aria-expanded={open !== null} aria-describedby={open === "tip" ? id : undefined}
        onPointerEnter={(e) => { if (e.pointerType !== "mouse" || isSheet()) return; if (me.current) clearTimeout(timer.current); else if (!current?.pinned) later(() => show(false), current ? SWAP_MS : OPEN_MS); }}
        onPointerLeave={(e) => { if (e.pointerType === "mouse") leave(); }}
        onFocus={(e) => { if (!isSheet() && e.currentTarget.matches(":focus-visible") && !current?.pinned) show(false); }}
        onBlur={(e) => {
          if (open !== "tip" || tip.current?.contains(e.relatedTarget as Node | null)) return;
          // a pinned one stays while its own words are being selected; the keyboard moving on to another control closes it
          if (!me.current?.pinned) leave(); else if (e.relatedTarget) close();
        }}
        onClick={() => { if (open === "tip" && me.current?.pinned) close(); else show(true); }}>
        {children(open !== null)}
      </button>
      {open === "tip" && createPortal(
        <div ref={tip} id={id} role="tooltip" className="dsc-g-tip" onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={(e) => { if (e.pointerType === "mouse") leave(); }}>{body}</div>, document.body)}
      {open === "sheet" && createPortal(
        <>
          <div className="dsc-g-back" onClick={close} />
          <div ref={sheet} role="dialog" aria-modal="true" aria-label={`Details of ${name}`} className="dsc-g-tip sheet">
            {body}
            <button ref={closeBtn} type="button" className="btn dsc-g-x" onClick={close}>Close</button>
          </div>
        </>, document.body)}
    </>
  );
}

/// The panel's words: whose they are, what its tag means, then one fact a line.
function Facts({ name, what, tag, most, old, lines }: { name: string; what: string; tag?: SlimView["tag"]; most?: boolean; old?: SlimView["old"]; lines: readonly DetailLine[] }) {
  return (
    <>
      <p className="dsc-g-h"><b>{name}</b> <span>{what}</span></p>
      {tag && <p className="dsc-g-p"><em className={`dsc-g-tag t-${tag}${old ? ` ${old.state}` : ""}`}>{tagLabel(tag, most, old)}</em> {tagText(tag, old)}</p>}
      <dl>
        {lines.map((x, i) => (
          <div key={i} className={x.k === null ? "one" : undefined}>
            {x.k !== null && <dt>{x.k}</dt>}
            <dd>{x.v}{x.sub?.map((s) => <small key={s}>{s}</small>)}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/// A row's second line: the fee target, then the pair (or how much of the volume is from three wallets). `line.say` is the
/// same in words for a screen reader, with how it compares with the new coin, so colour is never the only cue.
export function GroupLineButton({ line, name, what, tag, old, detail }: { line: GroupLine; name: string; what: string; tag?: SlimView["tag"]; old?: SlimView["old"]; detail: readonly DetailLine[] }) {
  return (
    <Detail className="dsc-g-line" label={line.say} name={name} body={<Facts name={name} what={what} tag={tag} old={old} lines={detail} />}>
      {(open) => (
        <>
          <span className={`dsc-g-sl s-${line.fee.state}`}><FeeMark icon={line.fee.icon} title={open ? undefined : `Fee ${line.fee.icon === "unread" ? "target" : "goes to"} ${line.fee.words}`} /><span className="dsc-g-tx">{line.fee.text}</span></span>
          {line.few && <span className="dsc-g-sl few"><span className="dsc-g-tx">{line.few}</span></span>}
          {line.pair && <span className={`dsc-g-sl pr s-${line.pair.state}`}><PairMark p={line.pair} size={14} title={open ? undefined : `Priced in ${line.pair.text}`} /><span className="dsc-g-tx">{line.pair.text}</span></span>}
        </>
      )}
    </Detail>
  );
}

/// A same-ticker row's second line (a server with SAME_TICKER=on): the first link, "+N" more, and what it is priced in when that
/// differs from the new coin. Its title says the links in full and that they are no verdict; the panel the same in lines.
export function TickLineButton({ t, name, what, tag, most, detail }: { t: TickView; name: string; what: string; tag?: SlimView["tag"]; most?: boolean; detail: readonly DetailLine[] }) {
  return (
    <Detail className="dsc-g-line" label={`${t.title} Details`} name={name} body={<Facts name={name} what={what} tag={tag} most={most} lines={detail} />}>
      {(open) => (
        <>
          <span className="dsc-g-sl s-dif tk-why" title={open ? undefined : t.title}><span className="dsc-g-ic" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{LINK}</svg></span><span className="dsc-g-tx">{t.first}{t.more > 0 && <> <span className="tk-more">+{t.more}</span></>}</span></span>
          {t.pair && <span className="dsc-g-sl pr s-dif"><PairMark p={t.pair} size={14} title={open ? undefined : `Priced in ${t.pair.text}`} /><span className="dsc-g-tx">priced in {t.pair.text}</span></span>}
        </>
      )}
    </Detail>
  );
}

/// The second row's tag, drawn twice: after the age, or on a phone at the start of the second line (dsc.css shows one). OG
/// is a button that says what it means.
function Tag({ tag, most, old, at }: { tag: NonNullable<SlimView["tag"]>; most?: boolean; old?: SlimView["old"]; at: "l1" | "l2" }) {
  const t = GROUP_TAG[tag], cls = `dsc-g-tag t-${tag}${old ? ` ${old.state}` : ""} ${at}`;
  return tag === "og"
    ? <Detail className={cls} label="OG: what it means" name="the OG tag" body={<p className="dsc-g-p">{t.text}</p>}>{() => t.label}</Detail>
    : <em className={cls} title={tagText(tag, old)}>{tagLabel(tag, most, old)}</em>;
}

/// One slim row: the second coin of the name, or a coin of the opened list. `chart`: the list has a sparkline column to leave empty.
export function SlimRow({ v, chart }: { v: SlimView; chart: boolean }) {
  return (
    <li className={`dsc-g-row${v.tag ? ` t-${v.tag}` : ""}${v.tick ? " tk" : ""}${v.quiet ? " quiet" : ""}`}>
      <span className="dsc-g-lg"><Logo src={logoSrc(v.image, 26)} label={v.symbol} size={26} style={{ borderRadius: 7 }} /><PairBadge p={v.line.badge} size={12} /></span>
      <span className="dsc-g-id">
        {v.tag && <span className="dsc-vh">{v.tag === "tick" ? "Other name, same ticker: " : v.tag === "old" ? "Older coin, same ticker or name: " : "Other coin of this name: "}</span>}
        {/* the link's hit area is the whole row (dsc.css); the two buttons stand over it */}
        <Link to={`/c/${encodeURIComponent(v.mint)}`} className="dsc-g-a"><b>{v.symbol}</b></Link>
        {v.name && <span className="dsc-coin-nm">{v.name}</span>}
        <span className="dsc-g-age" title={v.ageTitle}>{v.age}</span>
        {v.tag && <Tag tag={v.tag} most={v.most} old={v.old} at="l1" />}
        {v.why && <em className="dsc-g-tag t-story" title="How the story index links it to this card">{v.why}</em>}
      </span>
      {chart && <span className="dsc-chart" />}
      <span className="dsc-g-n b"><span className="dsc-vh">Buyers in 24 hours </span>{v.buyers}</span>
      <span className="dsc-g-n c"><span className="dsc-vh">Market cap </span><small aria-hidden="true">mc</small>{v.mcap}</span>
      <span className="dsc-g-n v"><span className="dsc-vh">Volume in 24 hours </span><small aria-hidden="true">24h</small>{v.vol}</span>
      <span className="dsc-g-go" aria-hidden="true"><small>{v.tag ? "24h" : ""}</small><i>›</i></span>
      <div className="dsc-g-l2">
        {v.tag && <Tag tag={v.tag} most={v.most} old={v.old} at="l2" />}
        {v.tick
          ? <TickLineButton t={v.tick} name={v.symbol} what={v.age && v.age !== "—" ? `${v.age} old` : "age not known"} tag={v.tag ?? undefined} most={v.most} detail={v.detail} />
          : <GroupLineButton line={v.line} name={v.symbol} what={v.age && v.age !== "—" ? `${v.age} old` : "age not known"} tag={v.tag} old={v.old} detail={v.detail} />}
      </div>
    </li>
  );
}

/// The footer of a grouped card and the list it opens. `list`: the opened rows (null while they are read the first time);
/// `error`: that read failed.
export function GroupFooter({ foot, open, onToggle, list, error, onRetry, chart, label }: { foot: GroupFoot; open: boolean; onToggle: () => void; list: { rows: SlimView[]; head: string; end: string | null; tick?: OpenedTick | null; old?: OpenedTick | null; story?: OpenedTick | null } | null; error: string | null; onRetry: () => void; chart: boolean; label: string }) {
  const id = useId();
  return (
    <>
      <p className="dsc-st-more dsc-others dsc-g-foot">
        <button type="button" className="linkish dsc-link" aria-expanded={open} aria-controls={id} onClick={onToggle}>{open ? "Hide" : `Show all ${foot.n}`}</button>
        {foot.parts.length > 0 && <span className="dsc-g-parts">{foot.parts.map((p) => <span key={p.key} title={p.title}>{p.text}</span>)}</span>}
      </p>
      <ul id={id} className="dsc-st-rows dsc-g-open" hidden={!open} aria-label={`Other coins of ${label}`} aria-busy={open && !list && !error ? true : undefined}>
        {open && !list && !error && <li className="dsc-g-note" role="status">Loading…</li>}
        {open && !list && error && <li className="dsc-g-note" role="alert">{error} <button type="button" className="linkish dsc-link" onClick={onRetry}>Try again</button></li>}
        {open && list && (
          <>
            {list.head && <li className="dsc-g-ord"><Detail className="dsc-g-ordb" name="the order of this list" body={<p className="dsc-g-p">{OPENED_TEXT}</p>}>{() => list.head}</Detail><small>24h</small></li>}
            {list.rows.map((v) => <SlimRow key={v.mint} v={v} chart={chart} />)}
            {list.end && <li className="dsc-g-note">{list.end}</li>}
            {list.old && (
              <>
                <li className="dsc-g-ord old-div"><Detail className="dsc-g-ordb" name="older coins with the same ticker or name" body={<p className="dsc-g-p">{OLD_OPENED_TEXT}</p>}>{() => list.old!.head}</Detail><small>24h</small></li>
                {list.old.rows.map((v) => <SlimRow key={v.mint} v={v} chart={chart} />)}
              </>
            )}
            {list.tick && (
              <>
                <li className="dsc-g-ord tk-div"><Detail className="dsc-g-ordb" name="coins with the same ticker" body={<p className="dsc-g-p">{TICK_OPENED_TEXT}</p>}>{() => list.tick!.head}</Detail><small>24h</small></li>
                {list.tick.rows.map((v) => <SlimRow key={v.mint} v={v} chart={chart} />)}
                {list.tick.end && <li className="dsc-g-note">{list.tick.end}</li>}
              </>
            )}
            {list.story && (
              <>
                <li className="dsc-g-ord story-div"><Detail className="dsc-g-ordb" name="earlier coins of the same story" body={<p className="dsc-g-p">{STORY_OPENED_TEXT}</p>}>{() => list.story!.head}</Detail><small>24h</small></li>
                {list.story.rows.map((v) => <SlimRow key={v.mint} v={v} chart={chart} />)}
                {list.story.end && <li className="dsc-g-note">{list.story.end}</li>}
              </>
            )}
          </>
        )}
      </ul>
    </>
  );
}
