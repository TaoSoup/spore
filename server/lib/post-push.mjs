// POST_PUSH=off|shadow|on (default shadow; the speed review, Dec 17 2026, "Build first" 1): a post's words reached a page
// only at its next poll (Discover's Trending every 10 s; the coin page's launch timeline at 2.5, 7.5, 17.5 and 37.5 s,
// then never: the "No story told, it was just slow" case), while the server had them a few hundred ms after the read.
// on: every stored post answer (lib/xposts.mjs addStored: its words, or that it cannot be read) is announced on the event
// stream as `post` with the post id's digits only and, when the New list waits for it, the mints of its listed coins
// that link it (at most PUSH_MINTS_MAX): never the post's text, handle or anything else of it. A page that shows that
// post (or one of those coins) reads its list once more; one that never gets the event polls as before. At most one
// event per post read, so at most XPOST_PER_MIN a minute: no extra request to X or anywhere else.
// shadow: nothing is sent; health `narrative.push` counts the events on would send, how many named listed coins, the
// coins of the New list that waited on them, and the event streams open at the time. off: nothing is constructed.
// The New list's own extra nudges (details, sites and posts asked between builds) are lib/new-coins.mjs `push`.
// Discover's Trending body is built once per snapshot and then served unchanged for a while, so a read on the event
// would get the list without the post: on, `freshen(id)` (lib/coinrows.mjs postStored) rebuilds every stories body that
// shows the post and the event is sent once that build is installed, at most PUSH_FRESH_WAIT_MS later (sent anyway
// then); a post no body shows is announced at once. Shadow calls nothing (no extra build).
const ID_RE = /^[1-9]\d{0,18}$/;
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const PUSH_MODES = Object.freeze(["off", "shadow", "on"]);
/** Mints carried by one event at most. */
export const PUSH_MINTS_MAX = 10;
/** The longest an event waits for the stories rebuild that shows its post. */
export const PUSH_FRESH_WAIT_MS = 5_000;

export class PostPush {
  /** `hub`: lib/events.mjs EventHub; `mintsOf(id)`: the listed coins that link post `id` (lib/new-coins.mjs mintsOfPost) or null. */
  /** `freshen(id)`: a promise settled when the stories bodies showing post `id` were rebuilt (lib/coinrows.mjs postStored), or null; `later(ms, fn)`: the wait's timer. */
  constructor({ mode = "shadow", hub = null, mintsOf = () => null, freshen = null, now = Date.now, later = null, log = console } = {}) {
    this.mode = PUSH_MODES.includes(mode) ? mode : "off"; this.hub = hub; this.mintsOf = mintsOf; this.freshen = typeof freshen === "function" ? freshen : null; this.log = log;
    this.now = now; this.later = typeof later === "function" ? later : (ms, fn) => { const t = setTimeout(fn, ms); t.unref?.(); return t; };
    this.stats = { would: 0, sent: 0, withMints: 0, waitingCoins: 0, clients: 0, errors: 0, waited: 0, waitTimeouts: 0, waitMaxMs: 0 };
  }
  /** The answer of post `id` was stored (lib/xposts.mjs addStored). */
  stored(id) {
    if (this.mode === "off" || typeof id !== "string" || !ID_RE.test(id)) return;
    let mints = [];
    try { const m = this.mintsOf(id); if (m) mints = [...m].filter((x) => typeof x === "string" && MINT_RE.test(x)).slice(0, PUSH_MINTS_MAX); } catch { mints = []; }
    this.stats.would++;
    if (mints.length) { this.stats.withMints++; this.stats.waitingCoins += mints.length; }
    this.stats.clients += this.hub?.clients?.size ?? 0;
    if (this.mode !== "on" || !this.hub) return;
    const send = () => { try { this.hub.emit("post", mints.length ? { id, mints } : { id }); this.stats.sent++; } catch (e) { this.stats.errors++; this.log.warn?.(`post push: ${e?.message ?? e}`); } };
    let wait = null;
    try { wait = this.freshen?.(id) ?? null; } catch { wait = null; }
    if (!wait || typeof wait.then !== "function") { send(); return; }
    // the stories body that shows it is rebuilt first, so the page's read on the event finds the post
    this.stats.waited++;
    const t0 = this.now();
    let done = false;
    const finish = (timedOut) => {
      if (done) return;
      done = true;
      if (timedOut) this.stats.waitTimeouts++;
      this.stats.waitMaxMs = Math.max(this.stats.waitMaxMs, Math.max(0, this.now() - t0));
      send();
    };
    this.later(PUSH_FRESH_WAIT_MS, () => finish(true));
    wait.then(() => finish(false), () => finish(false));
  }
  snapshot() { return { mode: this.mode, ...this.stats }; }
}
