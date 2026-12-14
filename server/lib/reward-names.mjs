// Names for the reward labels (REWARD_NAMES=on with REWARDS=on, docs/NEW-VIEW-SPEC.md 3.1): which charity a donate.gg
// config gives to, and the login behind a GitHub user id. Two public endpoints, nothing else, and only for ids read from
// a listed coin's own on-chain config: an id is checked before it goes into a URL, an answer is capped at 256 KB and 8 s,
// a redirect is followed only on the same host, and the User-Agent says nothing about this site. At most 10 requests a
// minute to donate.gg and 40 an hour to GitHub; each id is asked once, its answer kept 7 days (sqlite, reward_names), a
// failure tried again after an hour. While the tries fail (a timeout, a 429, a 5xx) a name read before stands until it is
// NAME_MAX_AGE_MS old; a 404 or a 410 says the account or config is gone, and its name goes at once. The names are outside text: control and invisible characters go, and 80 characters
// stay. They are shown as given, never filtered for wording.
import { PublicKey } from "./sdk.mjs";
import { readText } from "./rpc.mjs";
import { PerWindow } from "./rewards.mjs";

export const NAME_TTL_MS = 7 * 86_400_000, NAME_MAX_AGE_MS = 2 * NAME_TTL_MS, NAME_FAIL_MS = 3_600_000, NAME_TIMEOUT_MS = 8_000, NAME_MAX_BYTES = 256 * 1024, NAME_MAX = 80;
export const USER_AGENT = "reward-label-reader/1.0";
const MEM_MAX = 5_000, QUEUE_MAX = 500;

/** Outside text as a plain name: control, format and line-separator characters out, spaces folded, NAME_MAX characters; null when nothing is left. */
export function cleanName(v) {
  if (typeof v !== "string") return null;
  const t = v.slice(0, 2_000).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/[\p{Cf}\p{Cs}]/gu, "").replace(/\s+/g, " ").trim();
  return t ? [...t].slice(0, NAME_MAX).join("").trim() : null;
}

/** The two sources: how an id is checked, its URL, and what an answer says (`{ type, name }`; throws on an unusable one). */
export const SOURCES = Object.freeze({
  donate: {
    valid: (id) => { try { return typeof id === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id) && new PublicKey(id).toBase58() === id; } catch { return false; } },
    url: (id) => `https://api.donate.gg/api/v2/configs/${id}/beneficiaries`,
    limit: [10, 60_000],
    // Measured Dec 13 2026: `{ items: [{ type: "charity", available, name, ... }], nextCursor }`; a charity that opted out
    // keeps its type with `available: false` (and a stand-in name, never shown). Only one available charity is "charity".
    read: (j) => {
      if (!Array.isArray(j?.items)) throw new Error("unexpected answer");
      if (j.items.length !== 1 || j.nextCursor) return { type: j.items.length ? "many" : "none", name: null };
      const x = j.items[0];
      if (x?.type !== "charity") return { type: `other:${cleanName(x?.type) ?? "?"}`, name: null };
      return x.available === true ? { type: "charity", name: cleanName(x.name) } : { type: "unavailable", name: null };
    },
  },
  github: {
    valid: (id) => typeof id === "string" && /^[1-9]\d{0,19}$/.test(id),
    url: (id) => `https://api.github.com/user/${id}`,
    limit: [40, 3_600_000],
    read: (j, id) => {
      const name = cleanName(j?.login);
      if (!name || String(j.id) !== id) throw new Error("unexpected answer");
      return { type: "user", name };
    },
  },
});

/** A GET of JSON under the limits at the head of this file. Throws on anything but a 200 with JSON. */
export async function getJson(url, { fetchImpl = fetch, timeoutMs = NAME_TIMEOUT_MS, maxBytes = NAME_MAX_BYTES } = {}) {
  const host = new URL(url).host, signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; ; hop++) {
    const res = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": USER_AGENT }, redirect: "manual", signal });
    if (res.status >= 300 && res.status < 400) {
      res.body?.cancel?.().catch?.(() => {});
      const next = new URL(res.headers.get("location") ?? "", url);
      if (hop >= 2 || next.protocol !== "https:" || next.host !== host) throw new Error("redirected elsewhere");
      url = next.href;
      continue;
    }
    if (res.status !== 200) { res.body?.cancel?.().catch?.(() => {}); throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status }); }
    const text = await readText(res, maxBytes);
    if (text.length > maxBytes) throw new Error("answer too large");
    return JSON.parse(text);
  }
}

export class RewardNames {
  constructor({ db = null, fetchImpl = fetch, now = Date.now, later = null } = {}) {
    this.now = now; this.fetch = fetchImpl; this.stopped = false;
    this.later = typeof later === "function" ? later : (ms, fn) => { const t = setTimeout(fn, ms); t.unref?.(); return t; };
    this.mem = new Map(); // "kind:id" → { name, type, ok, at (ms: when this was the answer), next (ms: the next try) } | null (not stored)
    this.lanes = Object.fromEntries(Object.entries(SOURCES).map(([k, s]) => [k, { queue: new Set(), room: new PerWindow(...s.limit, now), busy: null, asking: null, timer: null }]));
    this.stats = { calls: 0, errors: 0, lastError: null };
    this.q = null;
    if (db?.db) {
      db.db.exec("CREATE TABLE IF NOT EXISTS reward_names (kind TEXT NOT NULL, id TEXT NOT NULL, name TEXT, type TEXT, ok INTEGER NOT NULL, at INTEGER NOT NULL, next INTEGER NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID;");
      this.q = { get: db.db.prepare("SELECT name, type, ok, at, next FROM reward_names WHERE kind = ? AND id = ?"), put: db.db.prepare("INSERT OR REPLACE INTO reward_names (kind, id, name, type, ok, at, next) VALUES (?, ?, ?, ?, ?, ?, ?)") };
    }
  }
  stop() { this.stopped = true; for (const L of Object.values(this.lanes)) { if (L.timer != null) clearTimeout(L.timer); L.timer = null; L.queue.clear(); } }
  /** What is known of an id, from memory only: `{ name, type, ok, at, next }` or null; an answer past NAME_MAX_AGE_MS is none. */
  get(kind, id) { const r = this.mem.get(`${kind}:${id}`); return r && !(r.ok && this.now() - r.at >= NAME_MAX_AGE_MS) ? r : null; }
  /** A listed coin's label shows this id: asked for when it is not known or its answer is due again (one indexed read the first time). */
  want(kind, id) {
    const L = this.lanes[kind];
    if (this.stopped || !L || !SOURCES[kind].valid(id)) return;
    const r = this.#stored(`${kind}:${id}`, kind, id);
    if (r && this.now() < r.next) return;
    if (L.asking !== id && L.queue.size < QUEUE_MAX) L.queue.add(id);
    this.#pump(kind);
  }
  /** An id's stored answer is put in memory (one indexed read the first time), so `get` has it; nothing is asked. */
  peek(kind, id) { if (!this.stopped && this.lanes[kind] && SOURCES[kind].valid(id)) this.#stored(`${kind}:${id}`, kind, id); }
  #stored(key, kind, id) {
    if (!this.mem.has(key)) {
      let r = null;
      try { const x = this.q?.get.get(kind, id); if (x) r = { name: x.name ?? null, type: x.type ?? null, ok: !!x.ok, at: Number(x.at) * 1000, next: Number(x.next) * 1000 }; } catch { r = null; }
      this.#keep(key, r);
    }
    return this.mem.get(key);
  }
  #keep(key, r) { this.mem.delete(key); this.mem.set(key, r); while (this.mem.size > MEM_MAX) this.mem.delete(this.mem.keys().next().value); }
  #pump(kind) {
    const L = this.lanes[kind];
    if (this.stopped || L.busy || L.timer != null || !L.queue.size) return;
    const wait = L.room.wait();
    if (wait > 0) { L.timer = this.later(wait, () => { L.timer = null; this.#pump(kind); }); return; }
    const id = L.queue.values().next().value;
    L.queue.delete(id); L.room.take();
    L.asking = id;
    L.busy = this.#ask(kind, id).finally(() => { L.busy = null; L.asking = null; this.#pump(kind); });
  }
  async #ask(kind, id) {
    const S = SOURCES[kind], key = `${kind}:${id}`;
    this.stats.calls++;
    let r;
    try { const x = S.read(await getJson(S.url(id), { fetchImpl: this.fetch }), id); const t = this.now(); r = { ...x, ok: true, at: t, next: t + NAME_TTL_MS }; }
    catch (e) {
      this.stats.errors++; this.stats.lastError = `${kind}: ${String(e?.message ?? e).slice(0, 120)}`;
      // a name read before stands until the next try, with the time it was read: it can only get older
      const t = this.now(), gone = e?.status === 404 || e?.status === 410, old = gone ? null : this.get(kind, id);
      r = old?.ok ? { ...old, next: t + NAME_FAIL_MS } : { name: null, type: null, ok: false, at: t, next: t + NAME_FAIL_MS };
    }
    this.#keep(key, r);
    try { this.q?.put.run(kind, id, r.name, r.type, r.ok ? 1 : 0, Math.floor(r.at / 1000), Math.floor(r.next / 1000)); } catch { /* asked again after a restart */ }
  }
  /** Resolves when no request is under way (tests). */
  async settle() { while (Object.values(this.lanes).some((L) => L.busy)) await Promise.all(Object.values(this.lanes).map((L) => L.busy)); }
  snapshot() { return { ...this.stats, queued: Object.values(this.lanes).reduce((n, L) => n + L.queue.size, 0), known: this.mem.size }; }
}
