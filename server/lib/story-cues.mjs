// Story cues (STORY_CUES, Fable plan step 6 "Pills"): at most one quiet "why now" pill per Discover story card, only
// when there is something to say. Pure: the stories build (lib/coinrows.mjs) hands in what it already has (the event
// header the card would show, the card's story updates with the quiet gap before the latest one, a narrative's
// creation time) and gets back the cue the card carries, plus every rule that applied, for health.
//
// - news: the card's header is the event header (lib/coinrows.mjs cardEvent `would` and applyEventHeader ran, so a
//   curated news source, not withdrawn, under 24 h old). Held (counted, not sent) when the header was not put on the
//   card (EVENT_HEADERS=shadow). A death is never named: `event.type` "death" only makes the page's dot quieter.
// - back: no coin was filed in the story's narrative for CUE_BACK_QUIET_S or more before its latest update, and that
//   update is under CUE_UPDATE_MAX_S old. Every such card also has updates, so Back goes before Update. Only a card of
//   one narrative: the gap is read from the card key's narrative alone, so a card whose keys hold another n: narrative
//   gets no Back (that narrative may have had filings in the spell).
// - update: the latest update is under CUE_UPDATE_MAX_S old.
// - new: the story's first coin launched under CUE_NEW_MAX_S ago and its narrative (when it has one) is as young.
//   Counted only: CUE_SEND_NEW is false until the owner decides.
// Order: news > back > update > new. Times only (unix s), never text: the page formats ages with its own clock.

/** The Update and Back pills show while the latest update is younger than this; New's age limit; Back's quiet spell. */
export const CUE_UPDATE_MAX_S = 86_400, CUE_NEW_MAX_S = 3_600, CUE_BACK_QUIET_S = 604_800;
/** New is computed and counted in health, never sent (owner decision pending). */
export const CUE_SEND_NEW = false;
/** The pills, in precedence order. */
export const CUE_PILLS = Object.freeze(["news", "back", "update", "new"]);
/** STORY_CUES modes. */
export const CUE_MODES = Object.freeze(["off", "shadow", "on"]);
/** The news pill's age limit: the same clock as lib/coinrows.mjs eventFresh (24 h from the post's own time, else the sourcing). */
const NEWS_MAX_S = 86_400;
/**
 * A death in an event header's sentence. Narrower than lib/story-events.mjs GRAVE_RE (which also holds arrests and
 * lawsuits): a wrong match only makes a card quieter, and no word on the page says "death". "dead" and "killed" only
 * in a death's phrasing ("found dead", "dead at 96", "was killed"), so "dead cat bounce" or "killed the bill" stay news.
 */
export const DEATH_RE = /(?<![\p{L}\p{N}])(?:died|dies|death|passe[sd] away|has passed|murdered|assassinated|(?:found|is|was|now|shot|confirmed) dead|dead at \d+|(?:was|were|been|is|are|being) killed)(?![\p{L}\p{N}])/iu;
/** The event-word kinds of a story_events row (words_kind) that mean a death or a memorial. */
const DEATH_WORDS = new Set(["rip", "memory", "years"]);

/** Whether event header `h` (StoryEvents.headers()) is about a death: its sentence, or its row's event words. Pure. */
export function eventIsDeath(h) {
  if (!h) return false;
  if (typeof h.wordsKind === "string" && DEATH_WORDS.has(h.wordsKind)) return true;
  return typeof h.text === "string" && DEATH_RE.test(h.text);
}

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const pid = (x) => (typeof x === "string" && /^\d{1,25}$/.test(x) ? x : null);

/**
 * The cue of story `card` at `nowS`: `{ cue, pill, raw: { news, back, update, new }, newsHeld }`. `cue` is what the card
 * carries (null: nothing to say, or the winner is New while CUE_SEND_NEW is false); `pill` the rule that won (null: none);
 * `raw` every rule that applied. Inputs:
 * - `ev`: the event header the card would show (cardEvent `would.h`) or null; `evShown`: it was put on the card.
 * - `upd`: the card's story updates (lib/story-updates.mjs cardUpdates: `latestAt`, `view`, `quietS`) or null.
 * - `narrCreatedAt(id)`: a narrative's creation time (unix s) or null; asked only once the coin test for New passed.
 * A card of fewer than 2 coins gets nothing (the page draws a single coin as a plain row). Pure apart from the reader.
 */
export function cardCue(card, { nowS, ev = null, evShown = false, upd = null, narrCreatedAt = null } = {}) {
  const raw = { news: false, back: false, update: false, new: false };
  const out = { cue: null, pill: null, raw, newsHeld: false };
  if (!card || !fin(nowS) || !Array.isArray(card.coins) || card.coins.length < 2) return out;
  // news: the header the card shows
  let news = null;
  if (ev && ev.show === true) {
    const t0 = fin(ev.postedAt) ? Math.min(ev.postedAt, fin(ev.sourcedAt) ? ev.sourcedAt : ev.postedAt) : ev.sourcedAt;
    if (fin(t0) && nowS - t0 < NEWS_MAX_S) {
      raw.news = true;
      if (evShown) {
        const handle = typeof ev.handle === "string" && ev.handle ? ev.handle : null;
        const label = typeof ev.label === "string" && ev.label.trim() ? ev.label.trim() : null;
        const at = fin(ev.postedAt) ? ev.postedAt : fin(ev.sourcedAt) ? ev.sourcedAt : null;
        news = { pill: "news", until: t0 + NEWS_MAX_S, event: { type: eventIsDeath(ev) ? "death" : "news", source: { handle, label, postId: pid(ev.originId) ?? pid(ev.postId), at }, setAt: fin(ev.sourcedAt) ? ev.sourcedAt : null } };
      } else out.newsHeld = true;
    }
  }
  // back and update: the latest update, while young
  let back = null, update = null;
  const latestAt = fin(upd?.latestAt) ? upd.latestAt : null;
  if (latestAt != null && card.updates && nowS - latestAt < CUE_UPDATE_MAX_S && nowS >= latestAt - 60) {
    const v = upd.view ?? card.updates;
    const coins = fin(v?.latest?.coins) && v.latest.coins > 0 ? v.latest.coins : null;
    const since = fin(v?.since) ? v.since : null;
    const fresh = (state, quietDays) => ({ pill: state, until: latestAt + CUE_UPDATE_MAX_S, fresh: { state, at: latestAt, quietDays, coins, startedAt: since, startedFrom: "updates" } });
    raw.update = true; update = fresh("update", null);
    const oneNarr = !Array.isArray(card.keys) || !card.keys.some((k) => typeof k === "string" && k !== card.key && /^n:\d+$/.test(k));
    if (oneNarr && fin(upd.quietS) && upd.quietS >= CUE_BACK_QUIET_S) { raw.back = true; back = fresh("back", Math.floor(upd.quietS / 86_400)); }
  }
  // new: every coin's launch time known, the first under an hour old; no updates; the narrative (if any) as young; a
  // post card's post as young (or of unknown time)
  let fresh = null;
  if (!card.updates) {
    let first = Infinity, known = true;
    for (const r of card.coins) { if (!fin(r?.createdAt)) { known = false; break; } if (r.createdAt < first) first = r.createdAt; }
    const postOk = !card.post || !fin(card.post.at) || nowS - card.post.at < CUE_NEW_MAX_S;
    if (known && fin(first) && nowS - first < CUE_NEW_MAX_S && nowS >= first - 60 && postOk) {
      const nid = Number.isInteger(card.narrative?.id) && card.narrative.id > 0 ? card.narrative.id : null; // a burst card carries id 0
      let ok = true;
      if (nid != null) { let c = null; try { c = typeof narrCreatedAt === "function" ? narrCreatedAt(nid) : null; } catch { c = null; } ok = fin(c) && nowS - c < CUE_NEW_MAX_S; }
      if (ok) { raw.new = true; fresh = { pill: "new", until: first + CUE_NEW_MAX_S, fresh: { state: "new", at: first, quietDays: null, coins: card.coins.length, startedAt: first, startedFrom: "coin" } }; }
    }
  }
  const win = news ?? back ?? update ?? fresh;
  if (!win) return out;
  out.pill = win.pill;
  out.cue = win.pill === "new" && !CUE_SEND_NEW ? null : win;
  return out;
}
