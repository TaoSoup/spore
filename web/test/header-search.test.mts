// The header's token search (src/lib/header-search.ts, components/HeaderSearch.tsx) and the removed official $SPORE strip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chartHref, isMintQuery, listView, mapAvailability, mapHref, NOT_ON_MAP, openHeaderSearch, orderResults, searchKey, searchQuery, setSearchOpener } from "../src/lib/header-search.ts";
import { SPORE_COIN } from "../src/lib/policy.ts";

const MINT = "HfzNFxar7oggDCHnK2ekkygDsLNuCGh3dXdRQS3wJTJY";
const OTHER = "9CuFcRfiqEsBEQUCPTTVHaruQU7n9N7HKNSEk5VEivu";
const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");

test("result actions: Chart opens the coin page, Map opens the map focused on the coin", () => {
  assert.equal(chartHref(OTHER), `/c/${OTHER}`);
  assert.equal(mapHref(OTHER), `/map?focus=${OTHER}`);
});

test("map availability: the server's onMap decides; an older server's tracked flag stands in; neither = not on the map", () => {
  assert.deepEqual(mapAvailability({ onMap: true, tracked: true }), { ok: true });
  assert.deepEqual(mapAvailability({ onMap: false, tracked: true }), { ok: false, title: NOT_ON_MAP }, "a Discover-only coin is tracked but off the map");
  assert.deepEqual(mapAvailability({ tracked: true }), { ok: true }, "older server: tracked counts");
  assert.deepEqual(mapAvailability({ tracked: false }), { ok: false, title: "Not on the map yet" });
  assert.deepEqual(mapAvailability({}), { ok: false, title: NOT_ON_MAP });
});

test("query: trimmed; a pasted mint as is; a pasted coin link as its mint; names untouched", () => {
  assert.equal(searchQuery("  pepe "), "pepe");
  assert.equal(searchQuery(` ${MINT}\n`), MINT);
  assert.equal(searchQuery(`https://pump.fun/coin/${MINT}`), MINT);
  assert.equal(searchQuery(`https://solscan.io/token/${MINT}?cluster=mainnet`), MINT);
  assert.equal(searchQuery(`https://sporemap.example/map?focus=${MINT}`), MINT);
  assert.equal(searchQuery("$SPORE"), "$SPORE");
  assert.equal(searchQuery("https://pump.fun/board"), "https://pump.fun/board", "a link without a mint is left alone");
  assert.equal(isMintQuery(MINT), true);
  assert.equal(isMintQuery("pepe"), false);
});

test("the official $SPORE comes first, the rest keep the server's order", () => {
  const rows = [{ mint: "a" }, { mint: SPORE_COIN }, { mint: "b" }];
  assert.deepEqual(orderResults(rows).map((r) => r.mint), [SPORE_COIN, "a", "b"]);
  assert.deepEqual(orderResults([{ mint: "a" }, { mint: "b" }]).map((r) => r.mint), ["a", "b"]);
});

test("keyboard: arrows move and wrap, Enter opens the chart, Shift+Enter the map only when on the map, Esc closes", () => {
  const on = () => true, off = () => false;
  const s = { active: 0, open: true, count: 3 };
  assert.deepEqual(searchKey(s, "ArrowDown", false, on), { active: 1, open: true, go: null, dismiss: false, handled: true });
  assert.equal(searchKey({ ...s, active: 2 }, "ArrowDown", false, on).active, 0, "wraps down");
  assert.equal(searchKey(s, "ArrowUp", false, on).active, 2, "wraps up");
  assert.deepEqual(searchKey({ ...s, open: false, active: 1 }, "ArrowDown", false, on), { active: 1, open: true, go: null, dismiss: false, handled: true }, "a closed list opens first");
  assert.deepEqual(searchKey({ ...s, active: 1 }, "Enter", false, on), { active: 1, open: false, go: "chart", dismiss: false, handled: true });
  assert.equal(searchKey({ ...s, active: 1 }, "Enter", true, on).go, "map");
  const offMap = searchKey({ ...s, active: 1 }, "Enter", true, off);
  assert.equal(offMap.go, null, "Shift+Enter on a coin not on the map opens nothing");
  assert.equal(offMap.open, true);
  assert.equal(searchKey({ ...s, open: false }, "Enter", false, on).go, null, "Enter on a closed list reopens it");
  assert.deepEqual(searchKey(s, "Escape", false, on), { active: 0, open: false, go: null, dismiss: false, handled: true });
  assert.equal(searchKey({ ...s, open: false }, "Escape", false, on).dismiss, true, "Esc on a closed list closes the field");
  assert.equal(searchKey({ active: 0, open: true, count: 0 }, "Enter", false, on).handled, false, "no results: Enter does nothing");
  assert.equal(searchKey({ active: 5, open: true, count: 2 }, "Enter", false, on).active, 1, "a stale index is clamped");
  assert.equal(searchKey(s, "a", false, on).handled, false, "typing is left to the field");
});

test("'/' opens the header search once it is mounted; unmounting hands it back", () => {
  assert.equal(openHeaderSearch(), false);
  let n = 0;
  const off = setSearchOpener(() => { n++; });
  assert.equal(openHeaderSearch(), true);
  assert.equal(n, 1);
  off();
  assert.equal(openHeaderSearch(), false);
});

test("the header renders the search before Launch, and '/' goes to it", () => {
  const app = src("App.tsx");
  // the search sits in the left group, after the wordmark; the tabs and Launch are on the right
  assert.match(app, /<div className="nav-left">[\s\S]*?className="wordmark"[\s\S]*?<HeaderSearch phone=\{phone\} \/>\s*<\/div>/);
  assert.doesNotMatch(app, /<HeaderSearch phone=\{phone\} \/>\s*<NavLink to="\/launch"/);
  assert.match(app, /if \(openHeaderSearch\(\)\) return true;/);
});

test("the official $SPORE strip is gone: no component, no render, no styles, no offsets", () => {
  assert.equal(existsSync(fileURLToPath(new URL("../src/components/OfficialCoin.tsx", import.meta.url))), false);
  const app = src("App.tsx");
  assert.doesNotMatch(app, /OfficialCoin/);
  const css = src("styles.css");
  assert.doesNotMatch(css, /\.official[\s{.-]/, "no .official strip rules");
  assert.doesNotMatch(css, /--strip-h/);
  assert.match(css, /grid-template-rows: auto 1fr auto;/, "the shell is nav, main, footer");
  assert.doesNotMatch(src("components/home/home.css"), /--strip-h/);
});

test("list view: a reply to an earlier query never shows, so Enter cannot open a coin from a previous search", () => {
  const bonk = { query: "bonk", coins: [{ mint: "bonk1" }], error: false };
  assert.deepEqual(listView("bonk", bonk), { rows: [{ mint: "bonk1" }], note: null });
  const typed = listView("wif", bonk);
  assert.deepEqual(typed, { rows: [], note: "Searching…" }, "typed ahead of the reply: old rows hidden");
  assert.equal(searchKey({ active: 0, open: true, count: typed.rows.length }, "Enter", false, () => true).go, null, "Enter opens nothing while searching");
  assert.equal(searchKey({ active: 0, open: true, count: typed.rows.length }, "Enter", true, () => true).go, null, "nor Shift+Enter");
  assert.deepEqual(listView(OTHER, bonk).rows, [], "a pasted mint waits for its own reply");
  assert.deepEqual(listView(`https://pump.fun/coin/${OTHER}`, { query: OTHER, coins: [{ mint: OTHER }], error: false }).rows, [{ mint: OTHER }], "a pasted link matches the reply to its mint");
  assert.deepEqual(listView(" bonk ", bonk).rows, [{ mint: "bonk1" }], "same query after trimming");
  assert.deepEqual(listView("wif", null), { rows: [], note: "Searching…" });
  assert.deepEqual(listView("  ", bonk), { rows: [], note: null });
  assert.deepEqual(listView("x", { query: "x", coins: [{ mint: "a" }, { mint: SPORE_COIN }], error: false }).rows.map((r) => r.mint), [SPORE_COIN, "a"]);
});

test("list view: an error belongs to its own query; a new query shows Searching…, not the old error", () => {
  const failed = { query: "bonk", coins: [], error: true };
  assert.deepEqual(listView("bonk", failed), { rows: [], note: "Search is not answering right now." });
  assert.deepEqual(listView("bonkk", failed), { rows: [], note: "Searching…" });
  assert.deepEqual(listView("zzz", { query: "zzz", coins: [], error: false }), { rows: [], note: "No coin matches “zzz”." });
  assert.deepEqual(listView(MINT, { query: MINT, coins: [], error: false }), { rows: [], note: "No pump.fun coin has this mint." });
});

test("accessibility: the listbox holds only options, notes are spoken from a live region outside it, actions are not inside an option", () => {
  const c = src("components/HeaderSearch.tsx");
  const lb = c.slice(c.indexOf('role="listbox"'));
  const lbBody = lb.slice(0, lb.indexOf("</div>"));
  assert.match(lbBody, /rows\.map\(/);
  assert.doesNotMatch(lbBody, /role="status"|hs-note|hs-keys/, "no notes or footer inside the listbox");
  assert.match(c, /<div className="sr-only" role="status" aria-live="polite">/, "an always-mounted live region");
  assert.ok(c.indexOf('role="status"') < c.indexOf('role="listbox"'), "the live region is outside the listbox");
  const row = c.slice(c.indexOf("function Row"), c.indexOf("export default"));
  const opt = row.slice(row.indexOf('role="option"'), row.indexOf('className="hs-acts"'));
  assert.doesNotMatch(opt, /<Link|<a |<button/, "no control inside the option");
  assert.match(row, /<div role="none"/, "the row wrapper is presentational");
  assert.match(row, /<span className="hs-acts" aria-hidden="true">/, "the Chart / Map buttons are hidden from screen readers");
  assert.match(c, /aria-controls=\{showRows \? listId : undefined\}/, "the combobox points at the listbox only while it exists");
});
