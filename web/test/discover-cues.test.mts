// The "why now" pill on Discover (a server with STORY_CUES=on; Fable plan step 6): lib/discover.ts cueView (the exact
// texts and titles, label vs @handle, same-day vs earlier-day time, expiry, unknown pills, plain text), the compact
// update line (updatesView compact), and the markup (components/DiscoverLine.tsx CuePill, KindTag hideWord,
// SubjectLineBlock foot): a plain span, never a control.
process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { StoryCue, StoryUpdate, StoryUpdates } from "../src/lib/api.ts";
import type { SubjectLine } from "../src/lib/discover.ts";
const D = await import("../src/lib/discover.ts");
const L = await import("../src/components/DiscoverLine.tsx");

const NOW = Date.UTC(2026, 11, 3, 12, 0) / 1000, H = 3600, DAY = 86_400;
const news = (o: Partial<NonNullable<StoryCue["event"]>> = {}, s: Partial<NonNullable<StoryCue["event"]>["source"]> = {}): StoryCue => ({
  pill: "news", until: NOW + 10 * H,
  event: { type: "news", source: { handle: "WatcherGuru", label: "Watcher.Guru", postId: "2128329942144323974", at: Date.UTC(2026, 11, 3, 2, 33) / 1000, ...s }, setAt: NOW - 9 * H, ...o },
});
const fresh = (pill: "update" | "back" | "new", o: Partial<NonNullable<StoryCue["fresh"]>> = {}): StoryCue => ({
  pill, until: NOW + 14 * H,
  fresh: { state: pill, at: NOW - 10 * H, quietDays: pill === "back" ? 11 : null, coins: 15, startedAt: NOW - 12 * DAY, startedFrom: "updates", ...o },
});

test("cueView: the four texts and titles, exactly", () => {
  assert.deepEqual(D.cueView(news(), NOW), { pill: "news", quiet: false, text: "News · Watcher.Guru 02:33", short: "News · Watcher.Guru", title: "Linked posts say this. Spore does not check it.", speak: "News · Watcher.Guru 02:33. Linked posts say this. Spore does not check it." });
  assert.deepEqual(D.cueView(fresh("update"), NOW), { pill: "update", quiet: false, text: "Update · 10 h", short: "Update · 10 h", speak: "Update 10 h ago.", title: "Latest update 10 h ago, 15 new coins. An update is a group of coins filed after a quiet spell of 6 h or more." });
  assert.deepEqual(D.cueView(fresh("back", { at: NOW - 8 * H }), NOW), { pill: "back", quiet: false, text: "Back after 11 d", short: "Back after 11 d", speak: "Back after 11 days quiet.", title: "No coins were filed in this story for 11 days before its latest update, 8 h ago." });
  assert.deepEqual(D.cueView(fresh("new", { at: NOW - 240, startedFrom: "coin" }), NOW), { pill: "new", quiet: false, text: "New", short: "New", speak: "New.", title: "The first coin of this story launched 4 min ago." });
});

test("cueView: label, else @handle, else just News; a bad handle is dropped; markup in a label is plain text", () => {
  assert.equal(D.cueView(news({}, { label: null }), NOW)!.text, "News · @WatcherGuru 02:33");
  assert.equal(D.cueView(news({}, { label: null, handle: "bad handle<>" }), NOW)!.text, "News · 02:33");
  assert.equal(D.cueView(news({}, { label: null, handle: null, at: null }), NOW)!.text, "News · 03:00", "no post time: the sourcing time");
  assert.equal(D.cueView(news({ setAt: null }, { label: null, handle: null, at: null }), NOW)!.text, "News");
  const v = D.cueView(news({}, { label: "<b>Night‮</b>   Desk with a very long name indeed" }), NOW)!;
  assert.ok(v.text.length <= "News · ".length + D.CUE_LABEL_MAX + 12);
  assert.equal(v.short, "News · <b>Night </b> Desk with…", "cut at a word, with an ellipsis; markup stays text");
});

test("cueView: an earlier day says its date; update ages in minutes and now; a death is quiet", () => {
  assert.equal(D.cueView(news({}, { at: Date.UTC(2026, 11, 2, 23, 40) / 1000 }), NOW)!.text, "News · Watcher.Guru Dec 2 23:40");
  assert.equal(D.cueView(fresh("update", { at: NOW - 360 }), NOW)!.text, "Update · 6 min");
  assert.equal(D.cueView(fresh("update", { at: NOW - 10 }), NOW)!.text, "Update · 1 min", "never 'now'");
  assert.equal(D.cueView(fresh("update", { at: NOW - 10 }), NOW)!.speak, "Update 1 min ago.");
  assert.equal(D.cueView(fresh("update", { coins: 0 }), NOW)!.title, "Latest update 10 h ago. An update is a group of coins filed after a quiet spell of 6 h or more.");
  const d = D.cueView(news({ type: "death" }), NOW)!;
  assert.equal(d.quiet, true);
  assert.doesNotMatch(d.text + d.title, /death|died|RIP|breaking/i);
});

test("cueView: nothing for no cue, an expired one, an unknown pill or a missing part", () => {
  for (const c of [undefined, null, "news", 3, {}, { ...news(), until: NOW }, { ...news(), until: NOW - 1 }, { ...news(), until: "x" }, { ...news(), pill: "hot" }, { pill: "news", until: NOW + 1 }, { pill: "update", until: NOW + 1 }, fresh("back", { quietDays: 0 }), fresh("update", { at: "x" as unknown as number })])
    assert.equal(D.cueView(c, NOW), null, JSON.stringify(c));
});

const up = (o: Partial<StoryUpdate> = {}): StoryUpdate => ({ at: NOW - 10 * H, subject: null, happened: null, post: null, coins: 15, ...o });
const ups = (o: Partial<StoryUpdates> = {}): StoryUpdates => ({ n: 12, since: Date.UTC(2026, 10, 21, 22) / 1000, latest: up(), earlier: [up({ at: NOW - 3 * DAY })], ...o });

test("updatesView compact: the count and the start only; the default line is unchanged; items and title the same", () => {
  const full = D.updatesView(ups(), NOW)!, compact = D.updatesView(ups(), NOW, { compact: true })!;
  assert.equal(full.line, "Update 10 h ago · 15 new coins · story since Nov 21");
  assert.equal(compact.line, "12 updates · story since Nov 21");
  assert.deepEqual([compact.title, compact.items], [full.title, full.items]);
  assert.equal(D.updatesView(ups({ since: null as unknown as number }), NOW, { compact: true })!.line, "12 updates");
});

const draw = (c: ReturnType<typeof D.cueView>) => renderToStaticMarkup(createElement(L.CuePill, { c }));

test("CuePill: a plain span with the dot, the title and the hidden note; never a control; nothing without a cue", () => {
  const html = draw(D.cueView(news(), NOW));
  assert.equal(html, '<span class="dsc-pill sm dsc-cue dsc-cue-news" title="Linked posts say this. Spore does not check it."><i aria-hidden="true"></i><span class="dsc-cue-full" aria-hidden="true">News · Watcher.Guru 02:33</span><span class="dsc-cue-short" aria-hidden="true">News · Watcher.Guru</span><span class="dsc-vh">News · Watcher.Guru 02:33. Linked posts say this. Spore does not check it.</span></span>');
  // a screen reader hears the same words at every width: only the hidden copy is not aria-hidden
  assert.equal((html.match(/<span class="dsc-cue-(full|short)" aria-hidden="true">/g) ?? []).length, 2);
  assert.match(draw(D.cueView(fresh("update"), NOW)), /<span class="dsc-vh">Update 10 h ago\.<\/span>/);
  assert.doesNotMatch(html, /<button|<a |tabindex|role=/);
  assert.match(draw(D.cueView(news({ type: "death" }), NOW)), /class="dsc-pill sm dsc-cue dsc-cue-news dsc-cue-quiet"/);
  assert.match(draw(D.cueView(fresh("back"), NOW)), /dsc-cue-back/);
  assert.equal(draw(null), "");
});

test("KindTag hideWord: the chip's word goes, 'about' stays; nothing when only the word was there", () => {
  const k = D.kindView("news_event", "Warren Buffett")!;
  const a = renderToStaticMarkup(createElement(L.KindTag, { k, hideWord: true }));
  assert.doesNotMatch(a, /dsc-kind"/);
  assert.match(a, /about Warren Buffett/);
  assert.equal(renderToStaticMarkup(createElement(L.KindTag, { k: D.kindView("news_event")!, hideWord: true })), "");
  assert.match(renderToStaticMarkup(createElement(L.KindTag, { k })), /<span class="dsc-kind"[^>]*>News<\/span>/, "unchanged without the option");
});

test("SubjectLineBlock foot: the News note at the end of the opened body; no foot, the same markup as before", () => {
  const SL = { subject: "Warren Buffett", happened: "Watcher.Guru reports he died at 96", keys: [], quote: false, chips: [], badge: null, who: "@WatcherGuru", when: "3 h ago", old: null, href: "https://x.com/i/status/2128329942144323974", words: "the post", quoted: null, auto: false, tone: "personal" } as unknown as Parameters<typeof L.SubjectLineBlock>[0]["L"];
  const plain = renderToStaticMarkup(createElement(L.SubjectLineBlock, { L: SL }));
  const withFoot = renderToStaticMarkup(createElement(L.SubjectLineBlock, { L: SL, foot: D.NEWS_NOTE }));
  assert.equal(renderToStaticMarkup(createElement(L.SubjectLineBlock, { L: SL, foot: undefined })), plain);
  assert.equal(withFoot, plain.replace("</div></details>", `<p class="dsc-ln-foot dsc-cue-note"><span>${D.NEWS_NOTE}</span></p></div></details>`));
  assert.match(plain, /dsc-ln-personal/, "a death's header keeps the quiet subject");
});

test("cueView: never 'Breaking' (owner rule); emoji are never cut in half", () => {
  assert.equal(D.cueView(news({}, { label: "BBC Breaking News", handle: "BBCBreaking" }), NOW)!.text, "News · BBC News 02:33");
  assert.equal(D.cueView(news({}, { label: null, handle: "BBCBreaking" }), NOW)!.text, "News · 02:33", "the handle is left out, not cut");
  assert.equal(D.cueView(news({}, { label: "BREAKING: Desk" }), NOW)!.short, "News · Desk");
  assert.equal(D.cueView(news({}, { label: "Breaking" }), NOW)!.text, "News · @WatcherGuru 02:33", "nothing left of the label: the handle");
  for (const l of ["BBC Breaking News", "The Wall Street Journal", "The Associated Press"]) assert.doesNotMatch(D.cueView(news({}, { label: l }), NOW)!.text, /\bbreaking\b/i, l);
  assert.equal(D.cueView(news({}, { label: "The Wall Street Journal" }), NOW)!.short, "News · The Wall Street Journal");
  const e = D.cueView(news({}, { label: "\u{1F98A}".repeat(26) }), NOW)!.short;
  assert.equal(e, `News · ${"\u{1F98A}".repeat(D.CUE_LABEL_MAX - 1)}…`, "whole characters, then the ellipsis");
});

test("cueShown: none on a story that left; a News pill only on a line that opens; others need no line", () => {
  const L = (o: Record<string, unknown>) => ({ href: null, words: null, quoted: null, ...o }) as unknown as SubjectLine;
  assert.equal(D.cueShown(news(), NOW, { line: L({ href: "https://x.com/i/status/1" }) })!.pill, "news");
  assert.equal(D.cueShown(news(), NOW, { line: L({ words: "the post" }) })!.pill, "news");
  assert.equal(D.cueShown(news(), NOW, { line: L({}) }), null, "a line with nothing to open: the note could not be read on touch");
  assert.equal(D.cueShown(news(), NOW, {}), null, "no subject line");
  assert.equal(D.cueShown(fresh("update"), NOW, {})!.pill, "update");
  assert.equal(D.cueShown(fresh("update"), NOW, { left: true }), null);
});
