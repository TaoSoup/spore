import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api, type Coin } from "../lib/api";
import { useDebounced } from "../lib/hooks";
import { short, usdCard } from "../lib/format";
import { chartHref, listView, mapAvailability, mapHref, searchKey, searchQuery, setSearchOpener, type SearchAnswer } from "../lib/header-search";
import { Logo, nameOf, sym } from "./Bits";
import "./header-search.css";

const SearchIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><circle cx="9" cy="9" r="6" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M13.5 13.5 18 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
);

/// One result: logo, $TICKER and name, short mint and market cap, then its two actions. The row itself opens the chart.
/// Only the coin's facts are the listbox option; the Chart / Map buttons sit beside it, hidden from screen readers
/// (the keyboard reaches them as Enter and Shift+Enter), so no control is nested in an option.
function Row({ c, i, id, active, onEnter, onChart, onDone }: { c: Coin; i: number; id: string; active: boolean; onEnter: () => void; onChart: () => void; onDone: () => void }) {
  const map = mapAvailability(c);
  const name = nameOf(c);
  const ticker = sym(c);
  const onRow = (e: MouseEvent<HTMLDivElement>) => { if (!(e.target as HTMLElement).closest(".hs-act")) onChart(); };
  return (
    <div role="none" data-i={i} className={`hs-row ${active ? "active" : ""}`}
      onMouseEnter={onEnter} onMouseDown={(e) => { if (!(e.target as HTMLElement).closest("a")) e.preventDefault(); }} onClick={onRow}>
      <div id={id} role="option" aria-selected={active} className="hs-opt">
        <Logo src={c.image} label={c.symbol} size={28} />
        <span className="hs-main">
          <span className="hs-l1"><b className="hs-sym">{ticker}</b>{name !== c.symbol && <span className="hs-name">{name}</span>}</span>
          <span className="hs-l2"><span title={c.mint}>{short(c.mint, 4)}</span>{c.mcapUsd != null && <span> · mcap {usdCard(c.mcapUsd)}</span>}</span>
          {!map.ok && <span className="sr-only">, {map.title.toLowerCase()}</span>}
        </span>
      </div>
      <span className="hs-acts" aria-hidden="true">
        <Link className="hs-act" to={chartHref(c.mint)} tabIndex={-1} onClick={onDone} title={`Open the ${ticker} chart`}>Chart</Link>
        {map.ok
          ? <Link className="hs-act" to={mapHref(c.mint)} tabIndex={-1} onClick={onDone} title={`Show ${ticker} on the map`}>Map</Link>
          : <span className="hs-act off" aria-disabled="true" title={map.title}>Map</span>}
      </span>
    </div>
  );
}

/// The header's token search. A compact field between the nav links and Launch; on a phone an icon that opens a
/// full-width field over the bar. Typing (debounced) asks /api/search; a pasted mint or coin link finds that coin.
/// Each result opens its chart (the coin page) or the map focused on it; Enter = chart, Shift+Enter = map, arrows move,
/// Esc closes. "/" anywhere opens it (App.tsx useShortcuts).
export default function HeaderSearch({ phone }: { phone: boolean }) {
  const nav = useNavigate();
  const loc = useLocation();
  const [q, setQ] = useState("");
  const dq = useDebounced(searchQuery(q), 200);
  // the last reply and the query it answers; a reply to an older query never shows or acts (listView)
  const [answer, setAnswer] = useState<SearchAnswer<Coin> | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [focusReq, setFocusReq] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const listId = useId();
  const hintId = useId();

  useEffect(() => {
    if (!dq) return;
    const ctl = new AbortController();
    api.search(dq, ctl.signal).then((r) => { setAnswer({ query: dq, coins: r.coins, error: false }); setActive(0); })
      .catch((e) => { if (!ctl.signal.aborted && (e as Error).name !== "AbortError") setAnswer({ query: dq, coins: [], error: true }); });
    return () => ctl.abort();
  }, [dq]);
  const { rows, note } = useMemo(() => listView(q, answer), [q, answer]);
  const busy = note === "Searching…";

  const close = useCallback(() => { setOpen(false); setExpanded(false); }, []);
  const done = useCallback(() => { setQ(""); setAnswer(null); close(); input.current?.blur(); }, [close]);
  // a click outside closes the list (and the phone's field); a page change too
  useEffect(() => {
    const onDoc = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close(); };
    document.addEventListener("pointerdown", onDoc);
    return () => document.removeEventListener("pointerdown", onDoc);
  }, [close]);
  useEffect(() => { close(); }, [loc.pathname, loc.search, close]);
  useEffect(() => { setExpanded(false); }, [phone]);
  // "/" opens the field (expanding it on a phone) and focuses it
  useEffect(() => setSearchOpener(() => { setExpanded(true); setOpen(true); setFocusReq((n) => n + 1); }), []);
  useEffect(() => { if (focusReq) { input.current?.focus(); input.current?.select(); } }, [focusReq]);
  useEffect(() => { pop.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const go = (c: Coin, where: "chart" | "map") => { done(); nav(where === "map" ? mapHref(c.mint) : chartHref(c.mint)); };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const r = searchKey({ active, open, count: rows.length }, e.key, e.shiftKey, (i) => mapAvailability(rows[i]).ok);
    if (!r.handled) return;
    e.preventDefault();
    e.stopPropagation(); // the map page's Escape would also drop its selected coin
    if (r.dismiss) { close(); input.current?.blur(); return; }
    setActive(r.active); setOpen(r.open);
    const c = rows[r.active];
    if (r.go && c) go(c, r.go);
  };

  const query = q.trim();
  const showList = open && query.length > 0;
  const showRows = showList && rows.length > 0;
  // read out by screen readers; the visible note in the list is the same text
  const spoken = !showList ? "" : note ?? `${rows.length} ${rows.length === 1 ? "coin" : "coins"} found.`;
  const optId = (i: number) => `${listId}-o${i}`;
  const field = !phone || expanded;
  return (
    <div className={`hs ${phone ? "hs-phone" : ""} ${field && phone ? "expanded" : ""}`} ref={box}>
      {!field ? (
        <button type="button" className="hs-trigger" aria-label="Search coins" title="Search coins (shortcut: /)" onClick={() => { setExpanded(true); setOpen(true); setFocusReq((n) => n + 1); }}><SearchIcon /></button>
      ) : (
        <div className="hs-field">
          <SearchIcon className="hs-icon" />
          <input ref={input} className="hs-input" value={q} placeholder="Search coins" spellCheck={false} autoComplete="off" enterKeyHint="search"
            role="combobox" aria-label="Search coins by name, ticker or mint" aria-expanded={showRows} aria-controls={showRows ? listId : undefined} aria-autocomplete="list" aria-describedby={hintId}
            aria-activedescendant={showRows ? optId(Math.min(active, rows.length - 1)) : undefined}
            onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
          <span id={hintId} className="sr-only">Enter opens the chart, Shift and Enter opens the map.</span>
          {busy ? <span className="hs-busy" aria-hidden="true" /> : !phone && !q && <kbd className="hs-kbd" aria-hidden="true">/</kbd>}
        </div>
      )}
      {field && phone && <button type="button" className="hs-cancel" onClick={() => { setQ(""); close(); }}>Cancel</button>}
      <div className="sr-only" role="status" aria-live="polite">{field ? spoken : ""}</div>
      {field && showList && (
        <div className="hs-pop" ref={pop}>
          {note && <div className="hs-note" aria-hidden="true">{note}</div>}
          {showRows && (
            <div id={listId} role="listbox" aria-label="Matching coins">
              {rows.map((c, i) => <Row key={c.mint} c={c} i={i} id={optId(i)} active={i === active} onEnter={() => setActive(i)} onChart={() => go(c, "chart")} onDone={done} />)}
            </div>
          )}
          {showRows && <div className="hs-keys" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> chart</span><span><kbd>⇧</kbd><kbd>↵</kbd> map</span><span><kbd>esc</kbd> close</span></div>}
        </div>
      )}
    </div>
  );
}
