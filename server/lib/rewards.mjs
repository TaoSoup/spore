// Reward types (REWARDS=on, docs/NEW-VIEW-SPEC.md 3.1): where a coin's creator fee goes, as one short label on its
// Discover rows (holder rewards, the creator, a charity or other donation, a GitHub account, a split, another wallet).
// No label is ever guessed: a coin not read yet, a failed read, an account we do not recognise, a paused config or a
// launch from before REWARDS_SINCE (an old cashback coin looks like an ordinary one) has none (null).
//
// What is on chain (checked Dec 13 2026 against 100 coins): a holder-reward coin has the flag on its curve and its
// `creator` is a program account, one per coin, never a person. A coin whose fee is shared has the pump_fees
// SharingConfig PDA of its mint as the curve's `creator`; that account names up to 10 recipients with fixed shares and
// says whether its admin gave up the right to change them (`adminRevoked`). A recipient is a wallet, a DonationFeePda
// (the escrow of one donate.gg config) or a SocialFeePda (the escrow of an account on a platform; 2 is GitHub). Every
// other coin's fee goes to the curve's `creator`.
//
// Limits:
// - RPC: only its own client (rewardsRpc) on REWARDS_RPC_URL, never RPC_URL's lanes and never a metered endpoint: a host
//   with "helius" in it is refused (refusedRpc), redirects are refused, and there is no other endpoint to fall back on.
//   At most CALLS_PER_MIN requests in any 60 s, counted where the request leaves, 100 accounts each.
// - Only coins a list build names (note) are read, and only while one named them in the last LISTED_MS.
// - The event loop: a PDA search is ~0.16 ms of curve math, so the loop gets a turn every 16; rewardOf is memory only.
// Results are kept in sqlite in two tables of this file's own (made only when the feature runs), so a restart asks again
// only for what is due. Nothing is signed or sent.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PUMP_SDK, PUMP_SDK_DIR, PUMP_FEE_PROGRAM_ID, PublicKey, feeSharingConfigPda, pk, b58 } from "./sdk.mjs";
import { Rpc, redact } from "./rpc.mjs";

/** Coins created before this (2026-09-12 00:00 UTC, unix s) get a label only when they are holder-reward coins. */
export const REWARDS_SINCE = Date.UTC(2026, 8, 12) / 1000;
/** Requests in any 60 s at most, accounts in one request. */
export const CALLS_PER_MIN = 10, CHUNK = 100;
/** A locked config is read again after this, one its admin can still change after that (ms). */
export const LOCKED_TTL_MS = 7 * 86_400_000, OPEN_TTL_MS = 3_600_000;
/** An open config last read longer ago than this says nothing until it is read again (ms). */
export const OPEN_MAX_AGE_MS = 24 * 3_600_000;
/** A coin no list named for this long is not read (ms); coins kept in memory; recipients remembered by address. */
export const LISTED_MS = 10 * 60_000, COINS_MAX = 6_000, ADDR_MAX = 20_000;
/** Waits after a failed request, and after a config or a recipient's escrow that was not there (ms): doubled up to the second value. */
export const FAIL_MS = [5_000, 5 * 60_000], MISSING_MS = [60_000, 3_600_000];
/** Coins named together are gathered this long before a request goes (ms). */
export const GATHER_MS = 1_000;
const PDA_STEP = 16, GITHUB = 2;

/** Each kind's chip text and tooltip (spec 3.1, word for word). */
export const REWARD_TEXT = Object.freeze({
  holders: ["Holder rewards", "The creator fee is set aside for holders, not the creator. pump.fun sends the payouts and decides who qualifies."],
  creator: ["Creator rewards", "The creator fee goes to the wallet named as this coin's creator."],
  charity: ["Charity", "The creator fee is set to go to donate.gg for this listed charity. The charity may not have agreed, and donate.gg may keep a cut."],
  donation: ["Donation via donate.gg", "The creator fee is set to go to donate.gg. We could not confirm who receives it."],
  github: ["GitHub account", "The creator fee is set aside for this GitHub account. Its owner may know nothing about this coin, and the fee may never be claimed."],
  split: ["Fee split", "The creator fee is divided between several recipients in fixed shares."],
  other: ["Other wallet", "The creator fee goes to a different wallet from the one named as creator at launch. We can't tell who owns it."],
});
const mk = (kind, { name = null, pct = null } = {}) => ({ kind, text: REWARD_TEXT[kind][0], name, pct, title: REWARD_TEXT[kind][1] });

// ---------------------------------------------------------------- the accounts
const feesIdl = JSON.parse(readFileSync(join(PUMP_SDK_DIR, "src/idl/pump_fees.json"), "utf8"));
const discOf = (name) => Buffer.from(feesIdl.accounts.find((x) => x.name === name).discriminator);
export const FEE_DISC = Object.freeze({ config: discOf("SharingConfig"), donation: discOf("DonationFeePda"), social: discOf("SocialFeePda") });
const FEE_PROGRAM = PUMP_FEE_PROGRAM_ID.toBase58();
/** Whether `info` (`{ owner, data }`, lib/rpc.mjs Rpc.account) is a pump_fees account of the kind `disc` names. */
const isFee = (info, disc) => info?.owner === FEE_PROGRAM && info.data.length > 8 && info.data.subarray(0, 8).equals(disc);
const sdkInfo = (info) => ({ data: info.data, owner: PUMP_FEE_PROGRAM_ID, executable: false, lamports: 0 });

/**
 * The SharingConfig of `mint` from its account: `{ recipients: [{ a, bps }], locked }` (one address once, its shares
 * summed), or null for anything else: another owner or type, another coin's, a paused one, shares that are not 100 %.
 */
export function decodeConfig(info, mint) {
  if (!isFee(info, FEE_DISC.config)) return null;
  try {
    const s = PUMP_SDK.decodeSharingConfig(sdkInfo(info));
    if (b58(s.mint) !== mint || !s.status || !("active" in s.status)) return null;
    const by = new Map();
    for (const x of s.shareholders) { const a = b58(x.address), bps = Number(x.shareBps); if (bps > 0) by.set(a, (by.get(a) ?? 0) + bps); }
    if (!by.size || [...by.values()].reduce((n, v) => n + v, 0) !== 10_000) return null;
    return { recipients: [...by].map(([a, bps]) => ({ a, bps })), locked: s.adminRevoked === true };
  } catch { return null; }
}

/**
 * What recipient `address` is, from its account (`info` null: there is none): `{ k: "donation", id (the donate.gg config),
 * mint (its coin) }`, `{ k: "social", id (the platform's user id), p (the platform) }`, `{ k: "wallet" }`, or `{ k: null }`
 * when we cannot say: a pump_fees account of another kind, or an address only a program can own with nothing at it (an
 * escrow not made yet reads the same).
 */
export function decodeRecipient(info, address) {
  if (info?.owner === FEE_PROGRAM) {
    try {
      if (isFee(info, FEE_DISC.donation)) { const d = PUMP_SDK.decodeDonationFeePda(sdkInfo(info)); return { k: "donation", id: b58(d.configId), mint: b58(d.baseMint) }; }
      if (isFee(info, FEE_DISC.social)) { const s = PUMP_SDK.decodeSocialFeePda(sdkInfo(info)); return { k: "social", id: String(s.userId), p: Number(s.platform) }; }
    } catch { /* unknown */ }
    return { k: null };
  }
  if (info) return { k: "wallet" };
  try { return { k: PublicKey.isOnCurve(pk(address).toBytes()) ? "wallet" : null }; } catch { return { k: null }; }
}

/**
 * The label of one coin, or null. `c`: the index's coin; `pda`: its SharingConfig address (null: not worked out yet);
 * `cfg`: `{ recipients: [{ a, bps, k, id?, p? }], locked, at }` or null (not read); `nameOf(kind, id)` → the resolved name
 * record `{ ok, type, name }` (lib/reward-names.mjs) or null. Pure.
 */
export function labelOf(c, { pda = null, cfg = null } = {}, nameOf = () => null) {
  if (!c) return null;
  if (c.holderReward) return mk("holders");
  if (!(c.createdAt >= REWARDS_SINCE) || !pda || !c.creator) return null;
  // Not shared: the curve names who gets the fee. Only as re-read after the launch: a config made in the launch's own
  // transaction changes it right after the CreateEvent the coin came from.
  if (c.creator !== pda) return c.refreshedAt > c.createdAt ? mk("creator") : null;
  const rs = cfg?.recipients;
  if (!rs?.length || rs.some((r) => !r.k)) return null;
  const gifts = rs.filter((r) => r.k === "donation");
  if (gifts.length === rs.length) {
    const names = new Set();
    for (const id of new Set(gifts.map((r) => r.id))) {
      const n = nameOf("donate", id);
      if (!n?.ok || n.type !== "charity") return mk("donation");
      names.add(n.name);
    }
    return mk("charity", { name: names.size === 1 ? [...names][0] ?? null : null });
  }
  if (rs.length > 1) return mk("split", { pct: gifts.length ? Math.round(gifts.reduce((n, r) => n + r.bps, 0) / 10) / 10 : null });
  const r = rs[0];
  if (r.k === "social" && r.p === GITHUB) { const n = nameOf("github", r.id); return mk("github", { name: n?.ok ? n.name ?? null : null }); }
  if (!c.launcher) return null; // the named creator is not known: we cannot say whether this is that wallet
  return mk(r.a === c.launcher ? "creator" : "other");
}

// ---------------------------------------------------------------- the client
/** At most `n` events in any `ms`: `take()` books one (false when full), `wait()` says how long until one fits. */
export class PerWindow {
  constructor(n, ms, now = Date.now) { this.n = n; this.ms = ms; this.now = now; this.at = []; }
  wait() { const cut = this.now() - this.ms; while (this.at.length && this.at[0] <= cut) this.at.shift(); return this.at.length < this.n ? 0 : Math.max(1, this.at[0] - cut); }
  take() { if (this.wait() > 0) return false; this.at.push(this.now()); return true; }
}

/** Why `url` may not serve the reward reads, or null: no URL, or a Helius host (metered; spec 2). */
export function refusedRpc(url) {
  let h;
  try { h = new URL(url).hostname.toLowerCase(); } catch { return "not a URL"; }
  return h.includes("helius") ? "its host is Helius" : null;
}

/**
 * The reward reads' own Rpc client on `url`, or null when it is refused. Every request it makes is counted on `budget`
 * where it leaves and thrown away over it, whatever lib/rpc.mjs would retry; a 429 is an error (our own waits follow) and
 * a redirect is refused, so a request never reaches another host.
 */
export function rewardsRpc({ url, log = console, fetchImpl = fetch, now = Date.now, budget = new PerWindow(CALLS_PER_MIN, 60_000, now) }) {
  if (refusedRpc(url)) return null;
  const limited = async (u, init) => {
    if (!budget.take()) throw new Error("over the minute's limit");
    const res = await fetchImpl(u, { ...init, redirect: "error" });
    if (res.status === 429) { res.body?.cancel?.().catch?.(() => {}); throw new Error("HTTP 429"); }
    return res;
  };
  const rpc = new Rpc({ url, rps: 5, concurrency: 1, timeoutMs: 15_000, fetchImpl: limited, log });
  rpc.budget = budget;
  return rpc;
}

// ---------------------------------------------------------------- the reader
const tick = () => new Promise((r) => setImmediate(r));
const growing = ([first, max], fails) => Math.min(max, first * 2 ** Math.min(20, Math.max(0, fails - 1)));

export class Rewards {
  /** `model`: the index (coins); `db`: lib/db.mjs Db; `rpc`: rewardsRpc's client or null (the reads stay off); `names`: lib/reward-names.mjs or null. */
  constructor({ model, db = model?.db ?? null, rpc = null, names = null, now = Date.now, log = console, gatherMs = GATHER_MS, later = null } = {}) {
    this.model = model; this.db = db; this.rpc = rpc; this.names = names; this.now = now; this.log = log; this.gatherMs = gatherMs;
    this.later = typeof later === "function" ? later : (ms, fn) => { const t = setTimeout(fn, ms); t.unref?.(); return t; };
    // mint → { asked (ms), pda, cfg, next (ms: when its config is due again), fails, unsure (reads in a row with a recipient we could not name), loaded (its stored row was looked at) }
    this.coins = new Map();
    this.check = new Set();  // mints whose config address is not worked out yet
    this.want = new Set();   // mints whose config is due
    this.open = new Map();   // mint → { recipients, locked }: configs read, waiting for what their recipients are
    this.addr = new Map();   // recipient address → decodeRecipient's answer; an escrow never changes, a wallet's is asked with its config
    this.recip = new Set();  // recipient addresses to read
    this.pauseUntil = 0; this.fails = 0; this.running = null; this.timer = null; this.stopped = false;
    this.stats = { rpcCalls: 0, rpcErrors: 0, lastError: null };
    this.q = null;
    if (db?.db) {
      db.db.exec(`CREATE TABLE IF NOT EXISTS coin_rewards (mint TEXT PRIMARY KEY, recipients TEXT NOT NULL, locked INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;`);
      const p = (sql) => db.db.prepare(sql);
      this.q = { get: p("SELECT recipients, locked, at FROM coin_rewards WHERE mint = ?"), put: p("INSERT OR REPLACE INTO coin_rewards (mint, recipients, locked, at) VALUES (?, ?, ?, ?)") };
    }
  }
  stop() { this.stopped = true; if (this.timer != null) clearTimeout(this.timer); this.timer = null; this.names?.stop?.(); }

  /** The label of `mint` from memory, or null. Never reads, never queues. */
  rewardOf(mint) {
    const c = this.model.coins.get(mint);
    if (!c) return null;
    const e = this.coins.get(mint);
    let cfg = e?.cfg ?? null;
    if (cfg && !cfg.locked && this.now() - cfg.at > OPEN_MAX_AGE_MS) cfg = null;
    return labelOf(c, { pda: e?.pda ?? null, cfg }, (kind, id) => this.names?.get(kind, id) ?? null);
  }

  /** The coins a list build shows: the ones whose label needs a read wait for it. Memory only, a Map look-up per coin. */
  note(mints) {
    if (this.stopped) return;
    const t = this.now();
    for (const mint of mints) {
      const c = this.model.coins.get(mint);
      if (!c || c.holderReward || !(c.createdAt >= REWARDS_SINCE)) continue; // the label needs no read, or there is none
      let e = this.coins.get(mint);
      if (e) this.coins.delete(mint); else e = { asked: t, pda: null, cfg: null, next: 0, fails: 0, unsure: 0, loaded: false };
      e.asked = t; this.coins.set(mint, e); // last asked last
      if (!e.pda || !e.loaded) { this.check.add(mint); continue; }
      this.#due(mint, c, e, t);
    }
    while (this.coins.size > COINS_MAX) { const m = this.coins.keys().next().value; this.coins.delete(m); this.check.delete(m); this.want.delete(m); this.open.delete(m); }
    this.#schedule(this.gatherMs);
  }
  /**
   * Makes `rewardOf` say what is stored of `mints` without asking for anything (the opened rows of a New card, GROUP_ROWS):
   * their config addresses in steps, as #work, their stored rows and the names read before. Never reads the chain, never queues.
   */
  async peek(mints) {
    let n = 0;
    for (const mint of mints) {
      const c = this.model.coins.get(mint);
      if (!c || c.holderReward || !(c.createdAt >= REWARDS_SINCE)) continue;
      let e = this.coins.get(mint);
      if (!e) this.coins.set(mint, e = { asked: -Infinity, pda: null, cfg: null, next: 0, fails: 0, unsure: 0, loaded: false });
      if (!e.pda) { if (++n % PDA_STEP === 0) await tick(); if (this.stopped) return; try { e.pda = feeSharingConfigPda(pk(mint)).toBase58(); } catch { continue; } }
      if (!e.loaded) { e.loaded = true; if (c.creator === e.pda) this.#load(mint, e); }
      for (const r of e.cfg?.recipients ?? []) { if (r.k === "donation") this.names?.peek?.("donate", r.id); else if (r.k === "social" && r.p === GITHUB) this.names?.peek?.("github", r.id); }
    }
  }
  /** Puts a coin with a config in line when that is due, and asks for the names its label shows. */
  #due(mint, c, e, t) {
    if (c.creator !== e.pda) return;
    if (e.cfg) for (const r of e.cfg.recipients) { if (r.k === "donation") this.names?.want("donate", r.id); else if (r.k === "social" && r.p === GITHUB) this.names?.want("github", r.id); }
    if (t >= e.next && !this.open.has(mint)) this.want.add(mint);
  }
  #listed(mint, t) { const e = this.coins.get(mint); return e && t - e.asked <= LISTED_MS ? e : null; }
  get queued() { return this.check.size + this.want.size + this.open.size; }

  #schedule(ms) {
    if (this.stopped || this.running || this.timer != null || !this.queued) return;
    this.timer = this.later(ms, () => { this.timer = null; this.run().catch((e) => { this.stats.lastError = String(e?.message ?? e).slice(0, 160); this.log.warn?.(`rewards: ${this.stats.lastError}`); }); });
  }
  /** Works through what waits until nothing does, the minute is full or a failure asks for a pause; one run at a time. */
  run() {
    this.running ??= this.#work().finally(() => { this.running = null; this.#schedule(this.#waitMs()); });
    return this.running;
  }
  #waitMs() { return this.rpc ? Math.max(this.gatherMs, this.pauseUntil - this.now(), this.rpc.budget?.wait?.() ?? 0) : 60_000; }

  async #work() {
    // the config addresses first (a PDA search each, the loop let go every 16), with each coin's stored row
    let n = 0;
    for (const mint of this.check) {
      this.check.delete(mint);
      const c = this.model.coins.get(mint), e = this.coins.get(mint);
      if (!c || !e) continue;
      if (++n % PDA_STEP === 0) await tick();
      if (this.stopped) return;
      try { e.pda ??= feeSharingConfigPda(pk(mint)).toBase58(); } catch { continue; }
      if (!e.loaded) { e.loaded = true; if (c.creator === e.pda) this.#load(mint, e); }
      this.#due(mint, c, e, this.now());
    }
    if (!this.rpc) { this.want.clear(); return; } // refused or none: what is stored is all there is
    while (!this.stopped && (this.want.size || this.recip.size || this.open.size)) {
      const t = this.now();
      if (t < this.pauseUntil || (this.rpc.budget?.wait?.() ?? 0) > 0) return;
      for (const m of this.want) if (!this.#listed(m, t)) this.want.delete(m);
      for (const m of this.open.keys()) if (!this.#listed(m, t)) this.open.delete(m);
      // recipients of configs already read first, then configs
      const addrs = [...this.recip].slice(0, CHUNK), mints = [...this.want].slice(0, CHUNK - addrs.length);
      if (!addrs.length && !mints.length) return;
      const got = await this.#read([...addrs, ...mints.map((m) => this.coins.get(m).pda)]);
      if (!got) return; // the pause is set; everything keeps its place
      addrs.forEach((a, i) => { this.recip.delete(a); this.addr.delete(a); this.addr.set(a, { ...decodeRecipient(got[i], a), at: this.now() }); });
      while (this.addr.size > ADDR_MAX) this.addr.delete(this.addr.keys().next().value);
      mints.forEach((m, i) => this.#config(m, got[addrs.length + i]));
      this.#settle(addrs);
      await tick();
    }
  }
  /** One getMultipleAccounts request (never more than one HTTP request), or null after a failure: the wait grows. */
  async #read(keys) {
    this.stats.rpcCalls++;
    try {
      const r = await this.rpc.call("getMultipleAccounts", [keys, { encoding: "base64", commitment: "confirmed" }], { retries: 0, timeoutMs: 15_000, maxBytes: 4 * 1024 * 1024, signal: AbortSignal.timeout(20_000) });
      if (!Array.isArray(r?.value) || r.value.length !== keys.length) throw new Error("unexpected answer");
      const out = r.value.map((v) => Rpc.account(v));
      this.fails = 0;
      return out;
    } catch (e) {
      this.stats.rpcErrors++; this.stats.lastError = redact(String(e?.message ?? e)).slice(0, 160);
      this.pauseUntil = this.now() + growing(FAIL_MS, ++this.fails);
      return null;
    }
  }
  /** A config's account as read: its recipients wait to be read, or (no usable config) it is tried again later. */
  #config(mint, info) {
    this.want.delete(mint);
    const e = this.coins.get(mint);
    if (!e) return;
    const cfg = decodeConfig(info, mint);
    // gone, paused or not readable: whatever was known is no longer sure
    if (!cfg) { e.cfg = null; e.next = this.now() + growing(MISSING_MS, ++e.fails); return; }
    e.fails = 0;
    const launcher = this.model.coins.get(mint)?.launcher ?? null;
    this.open.set(mint, cfg);
    for (const r of cfg.recipients) {
      if (r.a === launcher) this.addr.set(r.a, { k: "wallet", at: this.now() });
      else if (!this.#known(r.a)) { this.addr.delete(r.a); this.recip.add(r.a); } // the old answer goes, so #settle waits for the new one
    }
  }
  /**
   * What an address is, while that answer holds: an escrow for good, a wallet as long as an open config, one we could not
   * name never (an escrow not made yet looks the same, and is made minutes later).
   */
  #known(a) { const x = this.addr.get(a); return x?.k && (x.k === "donation" || x.k === "social" || this.now() - x.at < OPEN_TTL_MS) ? x : null; }
  /** The open configs whose recipients are all read now: kept, stored, their names asked for. */
  #settle() {
    const rows = [], t = this.now();
    for (const [mint, cfg] of this.open) {
      if (cfg.recipients.some((r) => !this.addr.has(r.a))) { for (const r of cfg.recipients) if (!this.addr.has(r.a)) this.recip.add(r.a); continue; }
      this.open.delete(mint);
      const e = this.coins.get(mint);
      if (!e) continue;
      const recipients = cfg.recipients.map(({ a, bps }) => {
        const x = this.addr.get(a);
        // a donation escrow made for another coin counts too: a coin can pay into one (seen on chain Dec 13 2026), and
        // whom it gives to is the escrow's own config id either way
        return { a, bps, k: x.k, ...(x.k === "donation" ? { id: x.id } : x.k === "social" ? { id: x.id, p: x.p } : null) };
      });
      const unsure = recipients.some((r) => !r.k);
      e.cfg = { recipients, locked: cfg.locked, at: t };
      e.unsure = unsure ? e.unsure + 1 : 0; // asked again after 1, 2, 4 ... minutes, never later than an open config
      e.next = t + (unsure ? growing(MISSING_MS, e.unsure) : cfg.locked ? LOCKED_TTL_MS : OPEN_TTL_MS);
      rows.push([mint, JSON.stringify(recipients), cfg.locked ? 1 : 0, Math.floor(t / 1000)]);
      const c = this.model.coins.get(mint);
      if (c) this.#due(mint, c, e, t);
    }
    if (rows.length && this.q) { try { this.db.transaction(() => { for (const r of rows) this.q.put.run(...r); }); } catch (e) { this.stats.lastError = `store: ${e?.message ?? e}`.slice(0, 160); } }
  }
  /** A coin's stored config (one indexed read, the first time it is named). */
  #load(mint, e) {
    if (!this.q) return;
    try {
      const r = this.q.get.get(mint);
      const recipients = r ? JSON.parse(r.recipients) : null;
      if (!Array.isArray(recipients) || !recipients.length) return;
      const locked = !!r.locked, at = Number(r.at) * 1000;
      e.cfg = { recipients, locked, at };
      e.next = at + (recipients.some((x) => !x.k) ? MISSING_MS[0] : locked ? LOCKED_TTL_MS : OPEN_TTL_MS);
    } catch (x) { this.stats.lastError = `stored row: ${x?.message ?? x}`.slice(0, 160); }
  }

  /** Health `rewards`: `known`: the coins named lately by their label's kind (`none`: no label yet). */
  snapshot() {
    const known = {};
    for (const m of this.coins.keys()) { const k = this.rewardOf(m)?.kind ?? "none"; known[k] = (known[k] ?? 0) + 1; }
    const n = this.names?.snapshot?.() ?? null;
    return { mode: "on", reads: this.rpc ? "on" : "off", rpcCalls: this.stats.rpcCalls, rpcErrors: this.stats.rpcErrors, known, queued: this.queued, names: n ? "on" : "off", nameCalls: n?.calls ?? 0, nameErrors: n?.errors ?? 0, lastError: this.stats.lastError ?? n?.lastError ?? null };
  }
}
