// The launch timeline of one coin (GET /api/narrative/:mint) for the coin page.
// Debounced 150 ms, so a quick change of coin does not ask per step. While another coin's answer loads, the previous
// coin's answer stays (`stale`); the coin's answer replaces it, and no answer (a 404: not a subject, or a server
// without the route) removes it. Only the current coin's answer is ever shown: one that arrives for a coin already
// left changes nothing on screen (lib/narrative.ts shownAnswer). While the server is fetching post texts (`pending`)
// the hook asks again on a short ladder (nextPollMs) and lays each answer over the lines on screen (mergePoll: texts
// fill in, no line moves; a line the server stops listing stops waiting); when the ladder ends, what never came stops
// waiting (settle). A hidden tab does not ask; coming back restarts the ladder. The list is the one it opened with.
// A read that failed (not a 404) is told apart from "no answer": `failed` is set while the first read of a coin has
// not succeeded, so a caller never states "nothing here" from an error; `retry` asks again at once (`stale`
// meanwhile). The coin page shows nothing either way.
// A `post` event (POST_PUSH=on, lib/post-push.ts) for one of the posts on screen, or naming the coin, reads once more at
// once (at most once per POST_READ_GAP_MS, never over a read under way, past the browser's HTTP cache), before or after
// the ladder ended; the ladder stays as it is: a step due meanwhile is held for that read and then asked at the time it
// was due (never pushed back, never asked twice), so a server that sends no such event is read as before.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, type Narrative } from "../../lib/api";
import { useEvents } from "../../lib/events";
import { useDebounced } from "../../lib/hooks";
import { mergePoll, nextPollMs, settle, shownAnswer } from "../../lib/narrative";
import { narrativeWants, throttled, type PostEvent } from "../../lib/post-push";

/// A read that did not answer (network, 5xx after the retries, timeout): not the same as a 404's "no answer".
const FAILED = Symbol("failed");
type Got = { mint: string | null; data: Narrative | null; failed?: boolean; loading?: boolean };

export function useNarrative(mint: string | null): { data: Narrative | null; stale: boolean; failed: boolean; retry: () => void } {
  const dm = useDebounced(mint, 150);
  // the last answer, and the mint it answers (a null answer has one too)
  const [got, setGot] = useState<Got>({ mint: null, data: null });
  // a retry runs the read below again
  const [round, setRound] = useState(0);
  const retry = useCallback(() => { setGot((g) => (g.failed ? { ...g, failed: false, loading: true } : g)); setRound((n) => n + 1); }, []);
  // the current coin's reaction to a `post` event (set by the read below)
  const onPost = useRef<((p: PostEvent) => void) | null>(null);
  useEvents({ post: (p) => onPost.current?.(p) }, !!dm);
  useEffect(() => {
    if (!dm) { setGot({ mint: null, data: null }); return; }
    // `again`: a `post` event came while a read was under way (once, below)
    let alive = true, busy = false, tries = 0, again = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // when the ladder's next step is due (ms, this browser's clock), while `timer` waits for it
    let due: number | null = null;
    // this coin's answer as shown
    let cur: Narrative | null = null;
    const hidden = () => typeof document !== "undefined" && document.hidden;
    const show = (n: Narrative | null) => { cur = n; setGot({ mint: dm, data: n }); };
    const ask = (fresh = false): Promise<Narrative | null | typeof FAILED> => api.narrative(dm, fresh).catch((e) => (e instanceof ApiError && e.status === 404 ? null : FAILED));
    // the next ask, or the end of the ladder; an ask under way plans when it answers
    const plan = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      due = null;
      if (!alive || busy || !cur?.pending || hidden()) return;
      const ms = nextPollMs(tries);
      if (ms === null) { show(settle(cur)); return; }
      due = Date.now() + ms;
      timer = setTimeout(poll, ms);
    };
    // the step a `post` event's read held, at the time it was due (at once when that has passed)
    const resume = (at: number) => {
      if (!alive || busy || !cur?.pending || hidden()) return;
      due = at;
      timer = setTimeout(poll, Math.max(0, at - Date.now()));
    };
    const poll = () => {
      timer = null; due = null; tries++; busy = true;
      void ask().then((fresh) => {
        busy = false;
        if (!alive) return;
        // a failed ask keeps what is shown and counts as a step
        if (fresh && fresh !== FAILED && cur) show(mergePoll(cur, fresh));
        next();
      });
    };
    busy = true;
    void ask().then((n) => {
      busy = false;
      if (!alive) return;
      if (n === FAILED) setGot({ mint: dm, data: null, failed: true }); else show(n);
      next();
    });
    // a post on screen was stored: one more read (not a step of the ladder); one under way is followed by it
    // (a step of the ladder due meanwhile waits for it, `held`, and keeps its time: no two reads at once, none pushed back)
    function once(held: number | null = null) {
      if (!alive || hidden()) return;
      if (busy) { again = true; return; }
      if (timer) { clearTimeout(timer); timer = null; held = due; }
      due = null;
      busy = true;
      void ask(true).then((fresh) => {
        busy = false;
        if (!alive) return;
        if (fresh && fresh !== FAILED) show(cur ? mergePoll(cur, fresh) : fresh);
        next(held);
      });
    }
    // after any read: the one a `post` event asked for meanwhile, else the held step at its time, else the ladder's next step
    function next(held: number | null = null) { if (again) { again = false; once(held); } else if (held !== null) resume(held); else plan(); }
    const soon = throttled(once);
    onPost.current = (p) => { if (narrativeWants(cur, dm, p)) soon(); };
    // back on the tab: the ladder starts over
    const onVisible = () => { if (hidden()) return; tries = 0; plan(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { alive = false; soon.cancel(); onPost.current = null; if (timer) clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [dm, round]);
  // what is on screen: the last answer that was for the coin selected at the time
  const shown = useRef(got);
  shown.current = shownAnswer(shown.current, got, mint);
  const on = shown.current.mint === mint;
  return { data: shown.current.data, stale: !on || !!shown.current.loading, failed: on && !!shown.current.failed, retry };
}
