// The header's token search (components/HeaderSearch.tsx): the decisions alone, so they can be tested without a browser.
// Each result has two actions: Chart (the coin page, /c/<mint>) and Map (the map focused on the coin, /map?focus=<mint>).
import type { Coin } from "./api";
import { SPORE_COIN } from "./policy";

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MINT_IN_RE = /[1-9A-HJ-NP-Za-km-z]{32,44}/g;

/// What is sent to /api/search. A pasted mint as is; a pasted link to a coin (pump.fun, Solscan, a Spore /c/ or ?focus= link)
/// as the mint it names, so pasting either finds the coin.
export function searchQuery(raw: string): string {
  const q = raw.trim();
  if (!q || MINT_RE.test(q)) return q;
  if (/^https?:\/\/|^[\w.-]+\.[a-z]{2,}\//i.test(q)) {
    const mints = q.match(MINT_IN_RE);
    if (mints?.length) return mints[mints.length - 1];
  }
  return q;
}
export const isMintQuery = (q: string) => MINT_RE.test(q);

export const chartHref = (mint: string) => `/c/${mint}`;
export const mapHref = (mint: string) => `/map?focus=${encodeURIComponent(mint)}`;

/// Whether the Map action can open the coin: /api/search says `onMap` (the server's model.onMap: tracked, not a
/// Discover-only coin that is not yet a parent, a root only with a child or a listed quote). An older server leaves the
/// field out; then a tracked coin counts as on the map (the map itself says "not on the map yet" for a miss).
export type MapAvailability = { ok: true } | { ok: false; title: string };
export const NOT_ON_MAP = "Not on the map yet";
export function mapAvailability(c: Pick<Coin, "onMap" | "tracked">): MapAvailability {
  const on = c.onMap ?? c.tracked ?? false;
  return on ? { ok: true } : { ok: false, title: NOT_ON_MAP };
}

/// The official $SPORE first, whatever the server's order (as the page search box does).
export function orderResults<T extends { mint: string }>(results: readonly T[]): T[] {
  const official = results.filter((c) => c.mint === SPORE_COIN);
  return official.length ? [...official, ...results.filter((c) => c.mint !== SPORE_COIN)] : [...results];
}

/// What the open list shows. `answer` is the last /api/search reply and the query it answered. Rows are shown (and act on
/// Enter or a click) only while that query is still the one in the field: between a keystroke and the reply to it, the
/// old query's coins are hidden and the note says "Searching…", so Enter never opens a coin from an earlier search.
export type SearchAnswer<T> = { query: string; coins: readonly T[]; error: boolean };
export type ListView<T> = { rows: T[]; note: string | null };
export function listView<T extends { mint: string }>(raw: string, answer: SearchAnswer<T> | null): ListView<T> {
  const query = searchQuery(raw);
  if (!query) return { rows: [], note: null };
  if (!answer || answer.query !== query) return { rows: [], note: "Searching…" };
  if (answer.error) return { rows: [], note: "Search is not answering right now." };
  const rows = orderResults(answer.coins);
  if (rows.length) return { rows, note: null };
  return { rows, note: isMintQuery(query) ? "No pump.fun coin has this mint." : `No coin matches “${raw.trim()}”.` };
}

/// One key in the field: the next highlighted row, whether the list is open, and what to open.
/// ArrowDown / ArrowUp move (wrapping) and open the list; Enter opens the highlighted row's chart, Shift+Enter its map
/// (only when the coin is on the map); Escape closes the list (or, already closed, asks to close the field).
export type KeyState = { active: number; open: boolean; count: number };
export type KeyResult = { active: number; open: boolean; go: "chart" | "map" | null; dismiss: boolean; handled: boolean };
export function searchKey(s: KeyState, key: string, shift: boolean, mapOk: (i: number) => boolean): KeyResult {
  const same = { active: s.active, open: s.open, go: null, dismiss: false, handled: false } as const;
  if (key === "Escape") return s.open ? { ...same, open: false, handled: true } : { ...same, dismiss: true, handled: true };
  if (!s.count) return same;
  const at = Math.min(Math.max(s.active, 0), s.count - 1);
  if (key === "ArrowDown") return { ...same, active: s.open ? (at + 1) % s.count : at, open: true, handled: true };
  if (key === "ArrowUp") return { ...same, active: s.open ? (at - 1 + s.count) % s.count : at, open: true, handled: true };
  if (key === "Enter") {
    if (!s.open) return { ...same, active: at, open: true, handled: true };
    if (shift) return mapOk(at) ? { ...same, active: at, open: false, go: "map", handled: true } : { ...same, active: at, handled: true };
    return { ...same, active: at, open: false, go: "chart", handled: true };
  }
  return same;
}

/// The "/" shortcut (App.tsx useShortcuts) opens and focuses the header search: the mounted search registers how.
let opener: (() => void) | null = null;
export function setSearchOpener(fn: () => void): () => void {
  opener = fn;
  return () => { if (opener === fn) opener = null; };
}
export function openHeaderSearch(): boolean {
  if (!opener) return false;
  opener();
  return true;
}
