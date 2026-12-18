// The Filters button of a Discover list and its panel (a side panel; a bottom sheet on a phone). What the filters do is
// lib/discover-filters.ts; the page applies them to the rows it has already read (pages/Discover.tsx). Everything is kept
// in this browser: the filters change only this reader's own list.
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useDialog } from "../lib/dialog";
import { useScrollLock } from "../lib/hooks";
import {
  CHARITY_HINT, PAD_CHIPS, QUOTE_CHIPS, TRI_WORD, TYPE_CHIPS, activeCount, deletePreset, emptyFilters, loadFilters, loadPresets, nextTri, numDefs,
  parseWords, presetOf, saveFilters, savePreset, splitMin, splitNewMins, withNewMins, type Filters, type ListName, type NumKey, type Presets, type Range, type Tri,
} from "../lib/discover-filters";
import { DEFAULT_MIN, MIN_HOLDERS, MIN_MCAPS, type NewMin } from "../lib/discover-new";
import "./discover-filters.css";

const store = () => (typeof window === "undefined" ? null : window.localStorage);

/// A list's filters, kept in this browser under the list's own key.
export function useListFilters(list: ListName): [Filters, (f: Filters) => void] {
  const [f, setF] = useState<Filters>(() => loadFilters(store, list));
  return [f, (next: Filters) => { setF(next); saveFilters(store, list, next); }];
}

export function FiltersButton({ n, open, onOpen, btnRef }: { n: number; open: boolean; onOpen: () => void; btnRef: RefObject<HTMLButtonElement | null> }) {
  return (
    <button ref={btnRef} type="button" className={`dfl-btn${n ? " on" : ""}`} aria-haspopup="dialog" aria-expanded={open} aria-label={n ? `Filters, ${n} set` : "Filters"} onClick={onOpen}>
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" /></svg>
      <span>Filters</span>
      {n > 0 && <b className="dfl-badge" aria-hidden="true">{n}</b>}
    </button>
  );
}

/// A three-state chip. Its name keeps the words drawn on it ("only Mayhem, only these"); the panel's one hint says what a tap
/// does (`hintId`), and `say` puts the new state in the panel's live line.
function TriChip({ text, title, state, onChange, hintId, say }: { text: string; title: string; state: Tri; onChange: (t: Tri) => void; hintId: string; say: (s: string) => void }) {
  return (
    <button type="button" className={`dfl-chip s${state}`} aria-label={`${state === 2 ? "only " : ""}${text}, ${TRI_WORD[state]}`} aria-describedby={hintId} title={`${title}. Tap: shown, hidden, only these`}
      onClick={() => { const n = nextTri(state); onChange(n); say(`${text}: ${TRI_WORD[n]}`); }}>
      {state === 2 && <span aria-hidden="true">only </span>}{text}
    </button>
  );
}
function Toggle({ text, title, on, onChange }: { text: string; title: string; on: boolean; onChange: (v: boolean) => void }) {
  return <button type="button" className={`dfl-chip${on ? " s2" : ""}`} aria-pressed={on} title={title} onClick={() => onChange(!on)}>{text}</button>;
}

/// Typed text kept as typed while the box is in use, given to `commit` only on Enter, on leaving the box, or when the panel
/// closes with the box still in use: a half-typed "5" of "5000" never reaches the list (nor this browser's storage), and the
/// value the list settles on (New's minimums snap to the list's floor) is put back only once the reader is done.
function useDraft<V>(value: V, show: (v: V) => string, same: (draft: string, v: V) => boolean, commit: (draft: string) => void) {
  const [draft, setDraft] = useState(() => show(value));
  const st = useRef({ draft, dirty: false, commit });
  st.current.commit = commit;
  useEffect(() => { if (!st.current.dirty) setDraft((d) => (same(d, value) ? d : show(value))); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const done = () => {
    const c = st.current;
    if (!c.dirty) return;
    c.dirty = false;
    c.commit(c.draft);
    // the value may not change (typed the same, or snapped to what it was): the box shows it as it works
    setDraft(show(value));
  };
  useEffect(() => () => { const c = st.current; if (c.dirty) { c.dirty = false; c.commit(c.draft); } }, []);
  const props = {
    value: draft,
    onChange: (e: { target: { value: string } }) => { st.current.draft = e.target.value; st.current.dirty = true; setDraft(e.target.value); },
    onBlur: done,
    onKeyDown: (e: { key: string }) => { if (e.key === "Enter") done(); },
  };
  return props;
}

/// A number box ("20k" and "$1,500" read too); empty means not set, text that is not a number leaves the value as it was.
function NumBox({ label, placeholder, value, onChange }: { label: string; placeholder: string; value: number | undefined; onChange: (v: number | undefined) => void }) {
  const props = useDraft(value, (v) => (v === undefined ? "" : String(v)), (d, v) => toNum(d) === v, (d) => { const n = toNum(d); if (n !== null) onChange(n); });
  return <input className="dfl-in" type="text" inputMode="decimal" enterKeyHint="done" placeholder={placeholder} aria-label={label} {...props} />;
}
const toNum = (t: string): number | undefined | null => {
  const s = t.trim().replace(/[$,\s]/g, "").toLowerCase();
  if (!s) return undefined;
  const m = /^(\d+(?:\.\d+)?)([km]?)$/.exec(s);
  return m ? Number(m[1]) * (m[2] === "k" ? 1e3 : m[2] === "m" ? 1e6 : 1) : null;
};

function WordsBox({ label, hint, words, onChange }: { label: string; hint: string; words: string[]; onChange: (w: string[]) => void }) {
  const props = useDraft(words, (w) => w.join(", "), (d, w) => parseWords(d).join(",") === w.join(","), (d) => onChange(parseWords(d)));
  const id = useId();
  return (
    <label className="dfl-words" htmlFor={id}>
      <span className="dfl-k">{label}</span>
      <input id={id} className="dfl-in wide" type="text" enterKeyHint="done" placeholder={hint} autoComplete="off" spellCheck={false} {...props} />
    </label>
  );
}

function Section({ title, n, open, children }: { title: string; n: number; open: boolean; children: ReactNode }) {
  return (
    <details className="dfl-sec" open={open}>
      <summary><span>{title}</span>{n > 0 && <b className="dfl-badge">{n}</b>}</summary>
      <div className="dfl-body">{children}</div>
    </details>
  );
}

const MCAP_PICKS = MIN_MCAPS.map((x) => Number(x.key)), HOLDER_PICKS = MIN_HOLDERS.map((x) => Number(x.key));
const NEW_PICKS = { mcap: MCAP_PICKS, holders: HOLDER_PICKS };
/// New's two minimums stay the list's own (the same two keys as before): a typed minimum that is not one of the old quick
/// picks is kept as the filter's own minimum over the largest pick under it (lib/discover-filters.ts splitMin), so the list
/// shows exactly what was typed.

export type NewMinCtl = { min: NewMin; setMin: (m: NewMin) => void };

export function FiltersPanel({ list, f, setF, onClose, returnFocus, tfWords, newMin }: {
  list: ListName; f: Filters; setF: (f: Filters) => void; onClose: () => void; returnFocus: RefObject<HTMLElement | null>; tfWords: string; newMin?: NewMinCtl;
}) {
  const ref = useDialog<HTMLDivElement>(true, onClose, { returnFocus });
  useScrollLock(true);
  const titleId = useId();
  const [presets, setPresets] = useState<Presets>(() => loadPresets(store, list));
  const [naming, setNaming] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const [said, say] = useState("");
  // New: a preset keeps the minimums as they work (the list's pick or the filter's own, whichever is larger)
  const asSaved = newMin ? withNewMins(f, newMin.min) : f;
  const current = presetOf(presets, asSaved);
  const name = list === "new" ? "New" : "Trending";
  const tri = <G extends "pad" | "type" | "quote">(g: G, k: keyof Filters[G], t: Tri) => setF({ ...f, [g]: { ...f[g], [k]: t } });
  const setRange = (k: NumKey, r: Range) => setF({ ...f, num: { ...f.num, [k]: r } });
  const triN = (g: Record<string, Tri>) => Object.values(g).filter(Boolean).length;
  const numN = Object.values(f.num).filter((r) => r.min !== undefined || r.max !== undefined).length;
  // New: market cap and holders minimums are the list's own two (with the filter's own minimum over them, see splitMin)
  const minOf = (k: NumKey): number | undefined => (newMin && k === "mcap" ? f.num.mcap.min ?? newMin.min.mcap : newMin && k === "holders" ? f.num.holders.min ?? (newMin.min.holders || undefined) : f.num[k].min);
  const setMinOf = (k: NumKey, v: number | undefined) => {
    if (newMin && (k === "mcap" || k === "holders")) {
      const s = splitMin(v, NEW_PICKS[k], k === "mcap" ? MCAP_PICKS[0] : 0);
      newMin.setMin({ ...newMin.min, [k]: s.base });
      setRange(k, { ...(s.own !== undefined ? { min: s.own } : {}), ...(f.num[k].max !== undefined ? { max: f.num[k].max } : {}) });
      return;
    }
    setRange(k, { ...f.num[k], min: v });
  };
  const reset = () => { setF(emptyFilters()); newMin?.setMin({ ...newMin.min, mcap: DEFAULT_MIN.mcap, holders: DEFAULT_MIN.holders }); };
  const load = (p: Filters) => {
    if (!newMin) { setF(p); return; }
    const s = splitNewMins(p, NEW_PICKS);
    newMin.setMin({ ...newMin.min, ...s.base });
    setF(s.f);
  };
  const save = () => {
    const n = (naming ?? "").trim();
    if (!n) { nameRef.current?.focus(); return; }
    setPresets(savePreset(store, list, n, asSaved));
    setNaming(null);
  };
  return createPortal(
    <div className="dfl-back" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className="dfl-panel" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="dfl-head">
          <b id={titleId}>Filters <span className="dfl-sub">{name}</span></b>
          <button type="button" className="dfl-x" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <div className="dfl-presets">
          {naming === null ? (
            <>
              <select className="dfl-sel" aria-label="Saved filters" value={current ?? ""} onChange={(e) => { const p = presets[e.target.value]; if (p) load(p); }}>
                <option value="" disabled>{Object.keys(presets).length ? "Saved filters" : "No saved filters"}</option>
                {Object.keys(presets).map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
              <button type="button" className="dfl-act" onClick={() => setNaming(current ?? "")}>Save</button>
              {current && <button type="button" className="dfl-act" title={`Delete “${current}”`} onClick={() => setPresets(deletePreset(store, list, current))}>Delete</button>}
              <button type="button" className="dfl-act" onClick={reset}>Reset</button>
            </>
          ) : (
            <form className="dfl-name" onSubmit={(e) => { e.preventDefault(); save(); }}>
              <input ref={nameRef} className="dfl-in wide" type="text" maxLength={40} autoFocus placeholder="Name these filters" aria-label="Name these filters" value={naming} onChange={(e) => setNaming(e.target.value)} />
              <button type="submit" className="dfl-act on">Save</button>
              <button type="button" className="dfl-act" onClick={() => setNaming(null)}>Cancel</button>
            </form>
          )}
        </div>
        <p id={hintId} className="dfl-hint dfl-tap">Tap a chip: shown, hidden, only these.</p>
        <span className="sr-only" aria-live="polite">{said}</span>
        <div className="dfl-scroll">
          <Section title="Launchpads" n={triN(f.pad)} open>
            <div className="dfl-chips">{PAD_CHIPS.map((c) => <TriChip key={c.key} text={c.text} title={c.title} state={f.pad[c.key]} onChange={(t) => tri("pad", c.key, t)} hintId={hintId} say={say} />)}</div>
            <p className="dfl-hint">Spore follows pump.fun launches.</p>
          </Section>
          <Section title="Launch type" n={triN(f.type)} open>
            <div className="dfl-chips">{TYPE_CHIPS.map((c) => <TriChip key={c.key} text={c.text} title={c.title} state={f.type[c.key]} onChange={(t) => tri("type", c.key, t)} hintId={hintId} say={say} />)}</div>
            <p className="dfl-hint">{CHARITY_HINT}</p>
          </Section>
          <Section title="Quote" n={triN(f.quote)} open>
            <div className="dfl-chips">{QUOTE_CHIPS.map((c) => <TriChip key={c.key} text={c.text} title={c.title} state={f.quote[c.key]} onChange={(t) => tri("quote", c.key, t)} hintId={hintId} say={say} />)}</div>
          </Section>
          <Section title="Numbers" n={numN} open={list === "new"}>
            {numDefs(list, tfWords).map((d) => {
              const picks: { text: string; min?: number; max?: number }[] = newMin && d.key === "mcap" ? MIN_MCAPS.map((x) => ({ text: x.text, min: Number(x.key) }))
                : newMin && d.key === "holders" ? MIN_HOLDERS.map((x) => ({ text: x.text, min: Number(x.key) })) : d.picks;
              const lo = minOf(d.key), hi = f.num[d.key].max;
              return (
                <div key={d.key} className="dfl-num">
                  <span className="dfl-k">{d.text}</span>
                  <span className="dfl-pair"><NumBox label={`${d.text}, min`} placeholder="Min" value={lo} onChange={(v) => setMinOf(d.key, v)} /><span aria-hidden="true">–</span><NumBox label={`${d.text}, max`} placeholder="Max" value={hi} onChange={(v) => setRange(d.key, { ...f.num[d.key], max: v })} /></span>
                  {picks.length > 0 && (
                    <span className="dfl-picks">
                      {picks.map((p) => {
                        const on = (p.min === undefined || p.min === (lo ?? 0)) && (p.max === undefined || p.max === hi) && (p.min !== undefined || p.max !== undefined);
                        return <button key={p.text} type="button" className={`dfl-pick${on ? " on" : ""}`} aria-pressed={on}
                          onClick={() => { if (p.min !== undefined) setMinOf(d.key, on && !newMin ? undefined : p.min); if (p.max !== undefined) setRange(d.key, { ...f.num[d.key], max: on ? undefined : p.max }); }}>{p.text}</button>;
                      })}
                    </span>
                  )}
                </div>
              );
            })}
            <p className="dfl-hint">A coin whose number is not known yet is not left out by a range.{newMin ? " New lists coins from a $2.5K market cap." : ""}</p>
          </Section>
          <Section title="Socials" n={Number(!!f.soc.xPost) + Number(!!f.soc.any)} open={false}>
            <div className="dfl-chips">
              <Toggle text="Has an X post" title="Only coins that link an X post" on={!!f.soc.xPost} onChange={(v) => setF({ ...f, soc: { ...f.soc, xPost: v || undefined } })} />
              <Toggle text="Has any social" title="Only coins that link X, a website or Telegram" on={!!f.soc.any} onChange={(v) => setF({ ...f, soc: { ...f.soc, any: v || undefined } })} />
            </div>
          </Section>
          <Section title="Keywords" n={Number(f.kw.inc.length > 0) + Number(f.kw.exc.length > 0)} open={false}>
            <WordsBox label="Show only names with" hint="dog, cat" words={f.kw.inc} onChange={(w) => setF({ ...f, kw: { ...f.kw, inc: w } })} />
            <WordsBox label="Leave out names with" hint="words, separated by commas" words={f.kw.exc} onChange={(w) => setF({ ...f, kw: { ...f.kw, exc: w } })} />
            <p className="dfl-hint">Matched in the name and ticker. Only your own list changes; the words stay in this browser.</p>
          </Section>
          {list === "new" && (
            <Section title="Same name" n={Number(!!f.same.firstOnly) + Number(!!f.same.hideAlso)} open={false}>
              <div className="dfl-chips">
                <Toggle text="New names only" title="Leave out a coin when an older coin has the same name" on={!!f.same.firstOnly} onChange={(v) => setF({ ...f, same: { ...f.same, firstOnly: v || undefined } })} />
                <Toggle text="Hide “Also trading”" title="Leave out the older coins of the name tagged Also trading" on={!!f.same.hideAlso} onChange={(v) => setF({ ...f, same: { ...f.same, hideAlso: v || undefined } })} />
              </div>
            </Section>
          )}
        </div>
        <div className="dfl-foot">
          <span className="dfl-hint">{activeCount(f) ? `${activeCount(f)} set` : "None set"} · kept in this browser</span>
          <button type="button" className="btn sm" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
