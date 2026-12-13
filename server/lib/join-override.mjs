// JOIN_OVERRIDE (off | shadow | on; default off): when the join check (lib/narr-recall.mjs continueGuard) refuses a model's
// answer for an OLD story because the coin's own words do not tie it there ("name_only", "no_anchor", "umbrella"), this
// module asks two narrow questions that could let such an answer through. shadow: both are only counted and recorded,
// nothing is filed differently. on: the copy rule lets the answer stand (refused() and allows() say true); the picture
// rule is never asked (Dec 11 hand check of 73 would-be filings: copy rule 1 of 47 plainly wrong, picture rule 5 of 26).
//
// - Copy rule: the refused coin has the exact name (case and spacing ignored) of at least COPY_MIN coins already filed
//   under that story. One indexed lookup per refused coin and story (Db.tagSameNameIn).
// - Picture rule: both cheap text reads (the first read and the quorum's second) picked the same OLD story and were
//   refused; the coin is then read once more WITH its picture by a vote engine (nothing stored), and the rule holds when
//   that read picks the same story. A careful read (it carries the picture) that picks the story the first read picked
//   counts too, at no extra request. Extra picture reads are capped (PIC_PER_HOUR) and skipped while the tagger has a
//   backlog (NarrTags decides), so live tagging keeps the GPU first.
//
// Each would-be filing (on: each answer let through, marked mode "on"; both reads must still agree before it is filed) is
// appended to `outPath` (JSONL) for the hand check, and the newest LAST_MAX are kept in health.
// Coin text is data: names are only compared, never followed.
import { appendFileSync } from "node:fs";

export const JOIN_OVERRIDE_MODES = Object.freeze(["off", "shadow", "on"]);
/** Refusals the override looks at (continueGuard's `why`); "not_recalled" and "aged_no_words" are left alone. */
export const OVERRIDE_WHY = Object.freeze(["name_only", "no_anchor", "umbrella"]);
/** Same-named coins already filed under the story, at least. */
export const COPY_MIN = 2;
/** Extra picture reads an hour at most. */
export const PIC_PER_HOUR = 30;
/** Coins remembered (oldest dropped first), and examples kept in health. */
export const SEEN_MAX = 5_000, LAST_MAX = 20;

const why3 = new Set(OVERRIDE_WHY);

export class JoinOverride {
  /**
   * `sameNameIn(id, name, mint)`: coins other than `mint` filed under narrative `id` with that name (Db.tagSameNameIn);
   * `titleOf(id)`: the story's title for the record; `outPath`: JSONL file of would-be filings (null: health only).
   */
  constructor({ mode = "off", sameNameIn, titleOf = () => null, outPath = null, now = Date.now, log = console } = {}) {
    this.mode = JOIN_OVERRIDE_MODES.includes(mode) ? mode : "off";
    this.sameNameIn = sameNameIn; this.titleOf = titleOf; this.outPath = outPath; this.now = now; this.log = log;
    this.coins = new Map(); // mint → { name, refused: Map(id → { why, roles: Set }), copy: Map(id → the copy rule holds), pic: { id, state } | null }
    this.picTimes = [];
    this.last = [];
    this.stats = {
      refusedReads: { quick: 0, second: 0, careful: 0 }, refusedCoins: { name_only: 0, no_anchor: 0, umbrella: 0 },
      copyWould: 0, copyAllowed: 0, copyFiled: 0, copyErrors: 0,
      picAsked: 0, picAgree: 0, picAgreeCareful: 0, picOther: 0, picNone: 0, picNoPicture: 0, picFailed: 0, picSkipped: 0, lastPicError: null,
      written: 0, writeErrors: 0,
    };
  }
  get on() { return this.mode !== "off"; }
  #coin(mint, name) {
    let s = this.coins.get(mint);
    if (!s) {
      s = { name: name ?? null, refused: new Map(), copy: new Map(), pic: null };
      this.coins.set(mint, s);
      if (this.coins.size > SEEN_MAX) this.coins.delete(this.coins.keys().next().value);
    }
    return s;
  }
  #record(rule, c, id, extra) {
    const row = { at: Math.floor(this.now() / 1000), rule, mint: c.mint, name: c.name ?? null, symbol: c.symbol ?? null, story: id, title: this.titleOf(id), ...extra };
    this.last.unshift(row); if (this.last.length > LAST_MAX) this.last.pop();
    if (!this.outPath) return;
    try { appendFileSync(this.outPath, JSON.stringify(row) + "\n"); this.stats.written++; } catch { this.stats.writeErrors++; }
  }
  /**
   * A read refused `id` for coin `c` (`role`: "quick" | "second" | "careful" | "pic"; `pic`: the read carried the
   * coin's picture). Counted; the copy rule is checked once per coin and story. True only when on and the copy rule
   * holds: the answer then stands.
   */
  refused(c, id, why, role, { pic = false } = {}) {
    if (!this.on || !c?.mint || !why3.has(why)) return false;
    const s = this.#coin(c.mint, c.name), st = this.stats;
    if (role === "pic") { if (s.pic && s.pic.id === id && s.pic.state === "asked") s.pic.state = "agree"; return false; }
    if (role in st.refusedReads) st.refusedReads[role]++;
    let r = s.refused.get(id);
    if (!r) { r = { why, roles: new Set() }; s.refused.set(id, r); st.refusedCoins[why]++; }
    r.roles.add(role);
    // a careful read (with the picture) that picks the story the first read picked: the picture rule, no extra request
    if (this.mode === "shadow" && role === "careful" && pic && r.roles.has("quick") && !s.pic) { s.pic = { id, state: "careful" }; st.picAgreeCareful++; this.#record("picture", c, id, { why, via: "careful" }); }
    return this.#copy(s, c, id, why) && this.mode === "on";
  }
  /** The copy rule for coin `c` and story `id`, looked up once (a failed lookup is asked again); counted when it holds. */
  #copy(s, c, id, why) {
    if (s.copy.has(id)) return s.copy.get(id);
    if (typeof c.name !== "string" || !c.name.trim()) return false;
    let n = 0;
    try { n = Number(this.sameNameIn(id, c.name.trim(), c.mint)) || 0; } catch { this.stats.copyErrors++; return false; }
    const ok = n >= COPY_MIN;
    s.copy.set(id, ok);
    if (ok) { if (this.mode === "on") this.stats.copyAllowed++; else this.stats.copyWould++; this.#record("copy", c, id, { why, sameName: n, ...(this.mode === "on" ? { mode: "on" } : null) }); }
    return ok;
  }
  /** On: whether the copy rule lets coin `c` be filed under `id` although the join check refused it for `why` (the re-check before filing; no read is counted). */
  allows(c, id, why) { return this.mode === "on" && !!c?.mint && why3.has(why) && this.#copy(this.#coin(c.mint, c.name), c, id, why); }
  /** On: both cheap reads agreed and a coin was filed by the copy rule (a careful read's own filing is in copyAllowed only). */
  filed() { this.stats.copyFiled++; }
  /** The story both text reads of `mint` picked and had refused, when its picture read is still to be asked; else null. */
  picWanted(mint) {
    if (this.mode !== "shadow") return null;
    const s = this.coins.get(mint);
    if (!s || s.pic) return null;
    for (const [id, r] of s.refused) if (r.roles.has("quick") && r.roles.has("second")) return id;
    return null;
  }
  /** Whether one more picture read fits in the hour's cap (counted as asked when it does). */
  picTake(mint, id) {
    const t = this.now(), cut = t - 3_600_000;
    while (this.picTimes.length && this.picTimes[0] < cut) this.picTimes.shift();
    const s = this.coins.get(mint);
    if (!s) return false;
    if (this.picTimes.length >= PIC_PER_HOUR) { this.stats.picSkipped++; s.pic = { id, state: "skipped" }; return false; }
    this.picTimes.push(t); this.stats.picAsked++; s.pic = { id, state: "asked" };
    return true;
  }
  /** Skipped for another reason (a backlog, the tagger stopping). */
  picSkip(mint, id) { const s = this.coins.get(mint); if (s && !s.pic) s.pic = { id, state: "skipped" }; this.stats.picSkipped++; }
  /** The picture read's outcome `v` (a vote: `{ kind, id }`, or null), or `err` (a failed request, "no_picture"). */
  picDone(c, id, v, err = null) {
    const s = this.coins.get(c.mint), st = this.stats;
    if (!s?.pic || s.pic.id !== id) return;
    if (err === "no_picture") { st.picNoPicture++; s.pic.state = "no_picture"; return; }
    if (err) { st.picFailed++; st.lastPicError = String(err).slice(0, 40); s.pic.state = "failed"; return; }
    // refused again for the same story (refused() set "agree"), or filed there now that the story is no longer OLD
    if (s.pic.state === "agree" || (v?.kind === "existing" && v.id === id)) {
      s.pic.state = "agree"; st.picAgree++;
      this.#record("picture", c, id, { why: s.refused.get(id)?.why ?? null, via: "picture_read" });
    } else if (!v || v.kind === "none") { st.picNone++; s.pic.state = "none"; }
    else { st.picOther++; s.pic.state = "other"; }
  }
  /** Health. */
  snapshot() {
    return { mode: this.mode, ...this.stats, refusedReads: { ...this.stats.refusedReads }, refusedCoins: { ...this.stats.refusedCoins }, picThisHour: this.picTimes.length, picPerHour: PIC_PER_HOUR, remembered: this.coins.size, last: this.last.slice(0, LAST_MAX) };
  }
}
