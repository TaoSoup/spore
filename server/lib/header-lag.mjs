// How long a New launch waits for its header (the speed review, Dec 17 2026, "How to measure"): per coin, when it was
// launched, when its details were read, when its linked post was first asked for, when the post was stored, when a
// build of the list first gave it a real header (a card line, a model's line or a quote: not "No story told yet", "No
// story told" or a link fact), and when the first announced build after that went out (SSE `newcoins`). Health
// `newView.headerLag` gives, for each stage, p50 / p90 / max seconds after the launch over the last LAG_KEEP coins, with
// how many coins reached it, and the two gaps that say where the time goes (stored → header, header → nudge).
// Memory only: one small record per coin, the oldest dropped past LAG_KEEP; nothing is read from the chain, sqlite or
// the network. Always on (it changes nothing on the page).
// Only coins launched after the counter started (`since`, the server's start) are recorded: a coin listed at a restart would
// be timed from a launch the server never saw, and its first build after the restart would read as a long wait.
// "ready" is when the server first held words for the card, whoever was looking: the post stored with text, or details
// with a description. "header" needs a build of the list, and the list is built only while somebody reads New, so it also
// measures when someone looked; `readyToHeader` says how much of the wait that is.
import { pcts } from "./xposts.mjs";

/** Coins kept (the oldest seen first go): about an hour of listed New coins on a busy day. */
export const LAG_KEEP = 2000;
/**
 * Coins dropped past LAG_KEEP that are remembered as gone (the oldest forgotten first). A dropped coin still on the list
 * is marked again on every trade ("asked") and every build ("header"); a fresh record would take those later times as
 * its first ones and push the percentiles up, so a gone coin is not recorded again while it is remembered.
 */
export const LAG_GONE_KEEP = 10000;
/** The stages after the launch, in the order a coin usually passes them. */
export const LAG_STAGES = Object.freeze(["details", "asked", "stored", "ready", "header", "nudged"]);

export class HeaderLag {
  constructor({ keep = LAG_KEEP, goneKeep = LAG_GONE_KEEP, since = 0 } = {}) {
    this.since = Number.isFinite(since) ? since : 0; // ms: coins launched before it are not recorded
    this.before = 0; // marks refused for a coin launched before `since`
    this.keep = Math.max(1, keep);
    this.goneKeep = Math.max(1, goneKeep);
    this.gone = new Set(); // mints dropped past `keep`, not recorded again (oldest forgotten past `goneKeep`)
    this.coins = new Map(); // mint → { launch (ms), details, asked, stored, header, nudged (ms, first time only) }
    this.waitNudge = new Set(); // mints with a header and no announced build after it yet
  }
  #entry(mint, createdAtS) {
    let e = this.coins.get(mint);
    if (e) return e;
    if (typeof mint !== "string" || !(createdAtS > 0) || this.gone.has(mint)) return null;
    if (createdAtS * 1000 < this.since) { this.before++; return null; }
    e = { launch: createdAtS * 1000 };
    this.coins.set(mint, e);
    while (this.coins.size > this.keep) {
      const k = this.coins.keys().next().value;
      this.coins.delete(k); this.waitNudge.delete(k);
      this.gone.add(k);
      while (this.gone.size > this.goneKeep) this.gone.delete(this.gone.values().next().value);
    }
    return e;
  }
  /** The first time `mint` (launched at `createdAtS`, unix s) reached `stage` (LAG_STAGES) is `atMs`; later marks change nothing. Whether it was taken. */
  mark(mint, createdAtS, stage, atMs) {
    if (!LAG_STAGES.includes(stage) || !Number.isFinite(atMs)) return false;
    const e = this.#entry(mint, createdAtS);
    if (!e || e[stage] != null) return false;
    e[stage] = Math.max(atMs, e.launch); // a clock a little behind the launch's reads as at the launch
    if (stage === "header" && e.nudged == null) this.waitNudge.add(mint);
    return true;
  }
  has(mint, stage) { return this.coins.get(mint)?.[stage] != null; }
  /** An announced build went out at `atMs`: the first nudge of every coin whose header came before it. */
  nudged(atMs) {
    for (const m of this.waitNudge) { const e = this.coins.get(m); if (e && e.nudged == null) e.nudged = Math.max(atMs, e.header ?? atMs); }
    this.waitNudge.clear();
  }
  /** Health: `{ coins, details, asked, stored, header, nudged, storedToHeader, headerToNudge }`, each `{ n, p50, p90, max }` in seconds or null. */
  snapshot() {
    const all = [...this.coins.values()], keys = ["p50", "p90", "max"], s = { scale: 1000, keys };
    const out = { coins: all.length, since: this.since ? new Date(this.since).toISOString() : null, before: this.before };
    for (const k of LAG_STAGES) out[k] = pcts(all.filter((e) => e[k] != null).map((e) => e[k] - e.launch), s);
    out.storedToHeader = pcts(all.filter((e) => e.stored != null && e.header != null).map((e) => Math.max(0, e.header - e.stored)), s);
    out.readyToHeader = pcts(all.filter((e) => e.ready != null && e.header != null).map((e) => Math.max(0, e.header - e.ready)), s);
    out.headerToNudge = pcts(all.filter((e) => e.header != null && e.nudged != null).map((e) => e.nudged - e.header), s);
    return out;
  }
}
