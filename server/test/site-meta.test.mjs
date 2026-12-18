// LORE_SITE's reader (lib/site-meta.mjs): which links are a site, the SSRF guards of a read (0 requests to non-public
// addresses: a rebinding resolver, redirects to 127.0.0.1 and 169.254.169.254, userinfo, IP literals, another port, http),
// what is kept of a page's head, and the reader's line, caps, caching and retries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HostGuard, ownAddresses, quickResolve } from "../lib/net.mjs";
import { Db } from "../lib/db.mjs";
import { siteUrlOf, siteUrlAllowed, readSite, parseHead, cleanSiteText, pickSiteText, sitePlaceholder, siteNamed, siteLoreText, SiteMeta, SITE_UA, SITE_RETRY_EMPTY_S, SITE_RETRY_UNREACHABLE_S, SITE_KEEP_OK_S, SITE_TEXT_MAX, siteDomainOf, SITE_WAITING_PER_DOMAIN } from "../lib/site-meta.mjs";
import { salesCopy } from "../lib/lore.mjs";
import { quiet } from "./helpers/tree.mjs";

const PUBLIC = "93.184.216.34";
const html = (head, body = "<p>hi</p>") => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
const page = (h, { status = 200, type = "text/html; charset=utf-8", headers = {} } = {}) => new Response(h, { status, headers: { "content-type": type, ...headers } });
const redirect = (to, status = 302) => new Response(null, { status, headers: { location: to } });
/** A fetchImpl that records every request (url and the pinned address) and answers from `routes` (url → Response or function). */
function fake(routes) {
  const calls = [];
  const fetchImpl = async (url, init, pin) => {
    calls.push({ url, address: pin?.address ?? null, init });
    const r = routes[url];
    if (!r) throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    return typeof r === "function" ? r() : r;
  };
  return { calls, fetchImpl };
}
const guardOf = (map) => new HostGuard({ resolve: async (h) => { const a = map[h]; if (!a) throw Object.assign(new Error("nx"), { code: "ENOTFOUND" }); return (Array.isArray(a) ? a : [a]).map((address) => ({ address, family: address.includes(":") ? 6 : 4 })); } });

test("siteUrlOf: plain sites are read (http as https); X posts go to the post reader; social pages stay chips; bad addresses are refused", () => {
  assert.deepEqual(siteUrlOf("https://nobodyinc.app"), { kind: "site", url: "https://nobodyinc.app/", host: "nobodyinc.app" });
  assert.deepEqual(siteUrlOf("nobodyinc.app/about#team"), { kind: "site", url: "https://nobodyinc.app/about", host: "nobodyinc.app" });
  assert.deepEqual(siteUrlOf("http://www.Ordynals.xyz/"), { kind: "site", url: "https://www.ordynals.xyz/", host: "ordynals.xyz" });
  assert.deepEqual(siteUrlOf("https://x.com/nobodycompany/status/1990000000000000001"), { kind: "xpost" });
  for (const u of ["https://x.com/nobodycompany", "https://t.me/zoo", "https://www.tiktok.com/@a/video/1", "https://github.com/a/b", "https://pump.fun/coin/abc", "https://dexscreener.com/solana/x", "https://trade.padre.gg/trade/solana/x", "https://axiom.trade/meme/x", "https://explorer.solana.com/address/x", "https://orb.helius.dev/address/x", "https://solana.fm/address/x", "https://trojan.app/x", "https://bloombot.app/x", "https://www.defined.fi/sol/x", "https://app.meteora.ag/pools/x", "https://photon-sol.tinyastro.io/en/lp/x", "https://info.dextools.io/x"]) assert.equal(siteUrlOf(u).kind, "social", u);
  for (const u of ["https://user:pw@nobodyinc.app/", "https://nobodyinc.app:8443/", "https://127.0.0.1/", "https://[::1]/", "https://2130706433/", "https://0x7f000001/", "https://router.local/", "https://intranet.corp/"]) assert.equal(siteUrlOf(u)?.kind, "refused", u);
  for (const u of [null, "", "soon", "ftp://a.com/", "javascript:alert(1)"]) assert.equal(siteUrlOf(u), null, String(u));
  assert.equal(siteUrlAllowed("http://nobodyinc.app/"), false);
  assert.equal(siteUrlAllowed("https://nobodyinc.app:443/"), true);
});

test("SSRF: no request ever reaches a non-public address (userinfo, IP literals, port, http, a resolver answering private, rebinding, redirects to 127.0.0.1 and 169.254.169.254)", async () => {
  const ok = page(html(`<title>Nobody</title><meta name="description" content="A pump.fun launchpad where every coin hires its own AI founder.">`));
  // refused before any lookup or request
  for (const url of ["https://user:pw@nobodyinc.app/", "https://93.184.216.34/", "https://[2606:4700::1]/", "https://nobodyinc.app:8443/", "http://nobodyinc.app/", "https://2130706433/"]) {
    const f = fake({ [url]: ok });
    let looked = 0;
    const guard = new HostGuard({ resolve: async () => { looked++; return [{ address: PUBLIC, family: 4 }]; } });
    const r = await readSite(url, { guard, fetchImpl: f.fetchImpl });
    assert.deepEqual([r.state, f.calls.length, looked], ["refused", 0, 0], url);
  }
  // a name that resolves to a private or metadata address, or to a mix of public and private: no request
  for (const a of ["127.0.0.1", "169.254.169.254", "10.0.0.8", "::1", "::ffff:127.0.0.1", "64:ff9b::a9fe:a9fe", "fd00::1", [PUBLIC, "192.168.1.1"]]) {
    const f = fake({ "https://evil.example.com/": ok });
    const r = await readSite("https://evil.example.com/", { guard: guardOf({ "evil.example.com": a }), fetchImpl: f.fetchImpl });
    assert.deepEqual([r.state, f.calls.length], ["refused", 0], String(a));
  }
  // DNS rebinding: public at first, private on the next answer. The first read connects to the vetted public address
  // only (pinned); a later read that resolves again gets the private answer and sends nothing.
  let n = 0;
  const rebind = new HostGuard({ ttlMs: 0, resolve: async () => [{ address: n++ === 0 ? PUBLIC : "127.0.0.1", family: 4 }] });
  const f1 = fake({ "https://rebind.example.net/": () => page(html(`<meta name="description" content="Rebinding test page with enough words here.">`)) });
  assert.equal((await readSite("https://rebind.example.net/", { guard: rebind, fetchImpl: f1.fetchImpl })).state, "ok");
  assert.deepEqual(f1.calls.map((c) => c.address), [PUBLIC], "the connection is pinned to the vetted address");
  const again = await readSite("https://rebind.example.net/", { guard: rebind, fetchImpl: f1.fetchImpl });
  assert.deepEqual([again.state, f1.calls.length], ["refused", 1], "the private answer gets no request");
  // redirects to 127.0.0.1, to the metadata address, to a name resolving there, to http, to another port: refused at that hop
  for (const to of ["https://127.0.0.1/", "https://169.254.169.254/latest/meta-data/", "https://meta.example.org/", "http://nobodyinc.app/", "https://nobodyinc.app:8080/", "https://u:p@nobodyinc.app/"]) {
    const f = fake({ "https://nobodyinc.app/": redirect(to), [to]: ok });
    const r = await readSite("https://nobodyinc.app/", { guard: guardOf({ "nobodyinc.app": PUBLIC, "meta.example.org": "169.254.169.254" }), fetchImpl: f.fetchImpl });
    assert.deepEqual([r.state, f.calls.map((c) => c.url)], ["refused", ["https://nobodyinc.app/"]], to);
  }
  // at most 3 redirects, each checked again; a fourth is not followed
  const hops = { "https://a.example.com/": redirect("https://b.example.com/"), "https://b.example.com/": redirect("https://c.example.com/"), "https://c.example.com/": redirect("https://d.example.com/"), "https://d.example.com/": redirect("https://e.example.com/"), "https://e.example.com/": ok };
  const fh = fake(hops);
  const rh = await readSite("https://a.example.com/", { guard: guardOf({ "a.example.com": PUBLIC, "b.example.com": PUBLIC, "c.example.com": PUBLIC, "d.example.com": PUBLIC, "e.example.com": PUBLIC }), fetchImpl: fh.fetchImpl });
  assert.deepEqual([rh.state, fh.calls.length], ["unreachable", 4]);
  // the request: the plain user-agent, no cookie, a connect timeout, manual redirects
  const fo = fake({ "https://nobodyinc.app/": ok });
  await readSite("https://nobodyinc.app/", { guard: guardOf({ "nobodyinc.app": PUBLIC }), fetchImpl: fo.fetchImpl });
  const init = fo.calls[0].init;
  assert.deepEqual([init.headers["user-agent"], "cookie" in init.headers, init.redirect, init.connectTimeoutMs], [SITE_UA, false, "manual", 3000]);
});

test("readSite: what is kept of a page (meta description, else og, else twitter; title and site name), and what is not", async () => {
  const guard = guardOf({ "nobodyinc.app": PUBLIC });
  const read = (resp) => { const f = fake({ "https://nobodyinc.app/": resp }); return readSite("https://nobodyinc.app/", { guard, fetchImpl: f.fetchImpl }); };
  const r = await read(page(html(`<title>nobody inc &amp; co</title><meta property="og:site_name" content="Nobody"><meta name="description" content="A pump.fun launchpad where every coin hires its own AI founder. It picks a market, researches it"><meta property="og:description" content="other">`)));
  assert.deepEqual([r.state, r.text, r.title, r.siteName, r.host], ["ok", "A pump.fun launchpad where every coin hires its own AI founder. It picks a market, researches it", "nobody inc & co", "Nobody", "nobodyinc.app"]);
  assert.equal((await read(page(html(`<meta name="description" content="short"><meta property="og:description" content="Launch a numbered coin signed with post-quantum keys.">`)))).text, "Launch a numbered coin signed with post-quantum keys.", "og when the description is too short");
  assert.equal((await read(page(html(`<meta content="The twitter card text that says enough words." name="twitter:description">`)))).text, "The twitter card text that says enough words.");
  assert.equal((await read(page(html("<title>Only a title here for the page</title>")))).state, "empty", "never the title alone");
  assert.equal((await read(page(html("", "<p>A long body text that is never read by the reader at all.</p>")))).state, "empty", "never body text");
  assert.equal((await read(page("{}", { type: "application/json" }))).state, "empty", "text/html only");
  assert.equal((await read(page(html(`<meta name="description" content="Vite + React + TS">`)))).state, "empty", "too short");
  for (const t of ["Web site created using create-react-app", "Generated by create next app", "Coming soon to a chain near you", "This domain is for sale, make an offer today", "Just a moment while we check your browser", "Lovable Generated Project with some more words"]) assert.equal((await read(page(html(`<meta name="description" content="${t}">`)))).state, "placeholder", t);
  assert.equal((await read(page("not found", { status: 404 }))).state, "placeholder");
  assert.equal((await read(page("", { status: 503 }))).state, "unreachable");
  // the cap: a head past 256 KB is not read on
  const big = html(`<meta name="x" content="${"a".repeat(300_000)}"><meta name="description" content="Words that come after the cap are never read here.">`);
  assert.equal((await read(page(big))).state, "empty");
  // a script in the head is never read as meta
  assert.equal((await read(page(html(`<script>document.write('<meta name="description" content="Injected text with enough words here.">')</script>`)))).state, "empty");
});

test("cleaning, placeholders, the name test, sales copy", () => {
  assert.equal(cleanSiteText("A&#32;<b>bold</b>\u0000 claim &#x263A; &rsquo;s‮"), "A bold claim ☺ ’s");
  assert.ok([...cleanSiteText("word ".repeat(200))].length <= SITE_TEXT_MAX);
  assert.deepEqual(parseHead(`<head><!-- <meta name="description" content="hidden comment text here ok"> --><title>T</title></head>`), { title: "T", description: "", og: "", twitter: "", siteName: "" });
  assert.equal(pickSiteText({ description: "four words are here", og: "This one has enough characters and words." }), "This one has enough characters and words.");
  assert.equal(sitePlaceholder("nobodyinc.app", { host: "nobodyinc.app" }), true, "the domain again");
  assert.equal(sitePlaceholder("Nobody Inc", { title: "nobody inc" }), true, "the title again");
  assert.equal(sitePlaceholder("A pump.fun launchpad where every coin hires its own AI founder.", { title: "Nobody", host: "nobodyinc.app" }), false);
  const rec = { state: "ok", host: "nobodyinc.app", title: "Home", siteName: null, text: "A pump.fun launchpad where every coin hires its own AI founder." };
  assert.equal(siteNamed(rec, { name: "nobody", symbol: "NOBODY" }), true, "the name in the domain label");
  assert.equal(siteNamed({ ...rec, host: "ordynals.xyz" }, { name: "Ordynals", symbol: "ORDYNALS" }), true);
  assert.equal(siteNamed({ ...rec, host: "bbc.co.uk", title: "BBC News" }, { name: "Tetsuo szn", symbol: "TSZN" }), false, "a famous site fails it");
  assert.equal(siteNamed({ ...rec, host: "launch.app", title: "Welcome to Tetsuo SZN" }, { name: "Tetsuo szn", symbol: "TSZN" }), true, "the name in the title");
  assert.equal(siteNamed({ ...rec, host: "ai.com" }, { name: "AI", symbol: "AI" }), false, "under 3 letters names nothing");
  assert.deepEqual(siteLoreText(rec, { name: "nobody", symbol: "nobody" }), { text: rec.text, host: "nobodyinc.app" });
  assert.equal(siteLoreText({ ...rec, state: "placeholder" }, { name: "nobody", symbol: "nobody" }), null);
  for (const t of ["The best memecoin on Solana.", "The next 100x gem", "Join the community and buy now", "To the moon!", "The world's first AI coin"]) assert.equal(salesCopy(t), true, t);
  for (const t of ["A pump.fun launchpad where every coin hires its own AI founder.", "the first launchpad where every coin builds a real company.", "Launch a numbered coin signed with post-quantum keys."]) assert.equal(salesCopy(t), false, t);
});

test("the reader: its own line, two at once and one per host, a day's cap, stored by url, retried on the design's schedule, never again when refused", async () => {
  let t = 1_790_000_000_000;
  const now = () => t, db = new Db(":memory:");
  const answers = new Map(), seen = [];
  let open = 0, maxOpen = 0;
  const hostsOpen = new Map();
  const read = async (url) => {
    const h = new URL(url).hostname;
    open++; maxOpen = Math.max(maxOpen, open); hostsOpen.set(h, (hostsOpen.get(h) ?? 0) + 1);
    assert.equal(hostsOpen.get(h), 1, "one request per host at a time");
    seen.push(url);
    await new Promise((r) => setTimeout(r, 5));
    open--; hostsOpen.set(h, hostsOpen.get(h) - 1);
    return answers.get(url) ?? { state: "unreachable", why: "ENOTFOUND" };
  };
  const sm = new SiteMeta({ daily: 7, db, now, log: quiet, read });
  answers.set("https://a.app/", { state: "ok", text: "A site that says enough about itself.", title: "A", siteName: null, host: "a.app" });
  answers.set("https://b.app/", { state: "empty", why: "no meta" });
  answers.set("https://c.app/", { state: "refused", why: "refusing" });
  assert.deepEqual(["https://a.app/", "https://a.app/x", "https://b.app/", "https://c.app/"].map((u) => sm.want(u)), ["ok", "ok", "ok", "ok"]);
  assert.equal(sm.want("https://b.app/"), "queued");
  await sm.idle();
  assert.equal(maxOpen, 2, "two at once");
  assert.deepEqual(db.siteGet("https://a.app/"), { url: "https://a.app/", host: "a.app", state: "ok", text: "A site that says enough about itself.", title: "A", siteName: null, fetchedAt: t / 1000, tries: 0, nextAt: t / 1000 + SITE_KEEP_OK_S });
  assert.equal(sm.want("https://a.app/"), "cached");
  assert.equal(sm.want("https://c.app/"), "done", "refused: never read again");
  // empty: again after 1 h, 6 h, 24 h, then left
  for (const wait of SITE_RETRY_EMPTY_S) {
    assert.equal(sm.look("https://b.app/").nextAt, t / 1000 + wait);
    assert.equal(sm.want("https://b.app/"), "cached");
    t += wait * 1000;
    assert.equal(sm.want("https://b.app/"), "ok"); await sm.idle();
  }
  assert.deepEqual([sm.look("https://b.app/").tries, sm.look("https://b.app/").nextAt, sm.want("https://b.app/")], [4, 0, "done"]);
  // unreachable: 15 min first
  assert.equal(sm.want("https://d.app/"), "ok"); await sm.idle();
  assert.equal(sm.look("https://d.app/").nextAt, t / 1000 + SITE_RETRY_UNREACHABLE_S[0]);
  const snap = sm.snapshot();
  assert.deepEqual([snap.ok, snap.empty, snap.refused, snap.unreachable, snap.stored.ok, snap.stored.empty, snap.stored.refused, snap.stored.unreachable], [1, 4, 1, 2, 1, 1, 1, 2]);
  assert.equal(snap.recent.at(-1).url, "https://d.app/");
  // the day's cap and the host's: SITE_DAILY reads in all, SITE_PER_HOST_DAILY per host
  const capped = new SiteMeta({ daily: 2, perHostDaily: 1, db: null, now, log: quiet, read });
  assert.deepEqual([capped.want("https://f.app/"), capped.want("https://f.app/2"), capped.want("https://g.app/"), capped.want("https://h.app/")], ["ok", "hostCap", "ok", "budget"]);
  await capped.idle();
  assert.deepEqual([seen.filter((u) => u.startsWith("https://f.app/")).length, capped.stats.hostCap], [1, 1], "one read of f.app today");
  assert.equal(capped.willRead("https://f.app/3"), false, "its domain's reads are spent: not pending");
  capped.stop();
  sm.stop(); db.close();
});

test("pinnedFetch connectTimeoutMs: a server that takes the TCP connection but never finishes TLS fails within it", async () => {
  const { createServer } = await import("node:net");
  const { pinnedFetch } = await import("../lib/net.mjs");
  const socks = [];
  const srv = createServer((s) => socks.push(s)); // accepts, never answers the TLS hello
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const t0 = Date.now();
  await assert.rejects(pinnedFetch(`https://silent.example.com:${srv.address().port}/`, { connectTimeoutMs: 300 }, { address: "127.0.0.1", family: 4 }), /no connection within 300 ms/);
  assert.ok(Date.now() - t0 < 3000);
  for (const s of socks) s.destroy();
  await new Promise((r) => srv.close(r));
});

test("parseHead stays linear on hostile heads (each under 50 ms on 256 KB)", () => {
  const N = 256 * 1024;
  const shapes = {
    "one long meta name": `<meta ${"a".repeat(N - 7)}>`,
    "a long meta of names and =": `<meta ${"a=".repeat(N / 2)}>`,
    "unclosed comments": "<!--".repeat(N / 4),
    "unclosed scripts": "<script ".repeat(N / 8),
    "unclosed styles": "<style ".repeat(N / 7),
    "titles with no >": "<title ".repeat(N / 7),
    "metas with no >": "<meta ".repeat(N / 6),
    "metas then one >": `${"<meta ".repeat(N / 6)}>`,
    "a title of <": `<title>${"<".repeat(N)}</title>`,
    "an unclosed </head": "</head ".repeat(N / 7),
    "many small metas": '<meta name="x" content="y">'.repeat(Math.floor(N / 26)),
  };
  for (const [k, v] of Object.entries(shapes)) {
    const t0 = performance.now();
    parseHead(v);
    const ms = performance.now() - t0;
    assert.ok(ms < 50, `${k}: ${ms.toFixed(1)} ms`);
  }
  const t0 = performance.now();
  cleanSiteText("<".repeat(N));
  assert.ok(performance.now() - t0 < 50, "cleanSiteText on a run of <");
  // the same head still reads as before: comments and scripts never give a meta, the first 64 metas are looked at
  assert.deepEqual(parseHead('<head><title>Nobody &amp; co</title><!-- <meta name="description" content="from a comment here ok"> --><script>var a = "<meta name=description content=bad>"</script><meta name="description" content="A real description of the site here"><meta property="og:site_name" content="Nobody"></head>'), { title: "Nobody & co", description: "A real description of the site here", og: "", twitter: "", siteName: "Nobody" });
  assert.equal(parseHead(`${'<meta name="x" content="y">'.repeat(64)}<meta name="description" content="too late to be looked at">`).description, "");
  assert.equal(parseHead(`<meta name="description" content="${"long ".repeat(500)}">`).description, "", "a meta tag over 2 KB is skipped");
});

test("readSite: the name lookup ends with the read's deadline (a silent name server holds no reader slot)", async () => {
  const guard = new HostGuard({ resolve: (h, { signal } = {}) => new Promise((resolve, reject) => { const t = setTimeout(() => resolve([{ address: PUBLIC, family: 4 }]), 3_000); signal?.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason); }, { once: true }); }) });
  const f = fake({ "https://slowdns.app/": () => page(html('<meta name="description" content="never asked for at all here">')) });
  const t0 = Date.now();
  const r = await readSite("https://slowdns.app/", { guard, fetchImpl: f.fetchImpl, timeoutMs: 300 });
  assert.ok(Date.now() - t0 < 1_500, `${Date.now() - t0} ms`);
  assert.deepEqual([r.state, f.calls.length], ["unreachable", 0]);
});

test("readSite: the linked host is kept (name test and label); a redirect onto a social or link page is no site", async () => {
  const guard = guardOf({ "nobodyinc.app": PUBLIC, "linktr.ee": PUBLIC, "nobody-home.net": PUBLIC });
  const f = fake({ "https://nobodyinc.app/": redirect("https://linktr.ee/nobody", 301), "https://linktr.ee/nobody": page(html('<title>nobody | Linktree</title><meta name="description" content="Linktree. Make your link do more for you today."><meta property="og:site_name" content="Linktree">')) });
  const r = await readSite("https://nobodyinc.app/", { guard, fetchImpl: f.fetchImpl });
  assert.deepEqual([r.state, r.host, f.calls.map((c) => c.url)], ["empty", "nobodyinc.app", ["https://nobodyinc.app/"]]);
  const g = fake({ "https://nobodyinc.app/": redirect("https://nobody-home.net/", 302), "https://nobody-home.net/": page(html('<title>Home</title><meta name="description" content="A pump.fun launchpad where every coin hires its own AI founder.">')) });
  const r2 = await readSite("https://nobodyinc.app/", { guard, fetchImpl: g.fetchImpl });
  assert.deepEqual([r2.state, r2.host, r2.finalHost], ["ok", "nobodyinc.app", "nobody-home.net"]);
  // the reader stores the linked host, whatever the redirect
  const sm = new SiteMeta({ daily: 5, db: null, log: quiet, read: async () => r2 });
  sm.want("https://www.nobodyinc.app/"); await sm.idle();
  assert.equal(sm.look("https://www.nobodyinc.app/").host, "nobodyinc.app");
  sm.stop();
});

test("the reader: per-host rules by registrable domain, a domain's share of the line, no per-host reasons in health", async () => {
  assert.deepEqual(["a1.evil.tld", "www.evil.tld", "evil.tld", "x.y.example.co.uk", "foo.vercel.app", "a.b.foo.vercel.app", "x.up.railway.app", "nobodyinc.app"].map(siteDomainOf),
    ["evil.tld", "evil.tld", "evil.tld", "example.co.uk", "foo.vercel.app", "foo.vercel.app", "x.up.railway.app", "nobodyinc.app"]);
  let release;
  const gate = new Promise((r) => { release = r; });
  const opened = [];
  const sm = new SiteMeta({ daily: 100, perHostDaily: 2, concurrency: 2, db: null, log: quiet, read: async (url) => { opened.push(url); await gate; return { state: "unreachable", why: "ECONNREFUSED" }; } });
  const asks = Array.from({ length: 8 }, (_, i) => sm.want(`https://a${i}.evil.tld/`));
  // one at a time per domain: a0 is read, then SITE_WAITING_PER_DOMAIN wait, the rest are busy
  assert.deepEqual(asks, ["ok", ...Array(SITE_WAITING_PER_DOMAIN).fill("ok"), ...Array(8 - 1 - SITE_WAITING_PER_DOMAIN).fill("busy")]);
  assert.equal(sm.want("https://legit.app/"), "ok", "another domain still gets in");
  assert.deepEqual(opened, ["https://a0.evil.tld/", "https://legit.app/"]);
  release(); await sm.idle();
  // the domain's day cap: two reads of evil.tld today, the others dropped
  assert.equal(opened.filter((u) => u.includes("evil.tld")).length, 2);
  const snap = sm.snapshot();
  assert.equal(snap.lastError, null, "a read's reason is never in health");
  assert.ok(snap.recent.every((x) => !("why" in x)));
  sm.stop();
});

test("ownAddresses: this machine's addresses and its IPv6 /64 are refused by the guard", async () => {
  const deny = ownAddresses({ interfaces: () => ({ eth0: [{ address: "2a01:4f8:1:2::10" }, { address: "93.184.216.99" }] }), extra: ["198.51.100.7"] });
  assert.deepEqual(["2a01:4f8:1:2::10", "2a01:4f8:1:2:abcd::1", "93.184.216.99", "198.51.100.7", "2a01:4f8:1:3::1", PUBLIC].map(deny), [true, true, true, true, false, false]);
  const guard = new HostGuard({ deny, resolve: async () => [{ address: "2a01:4f8:1:2::1", family: 6 }] });
  await assert.rejects(guard.assertPublic("nas.example.com"), /non-public/);
});

test("quickResolve: c-ares first; name servers it cannot use (ECONNREFUSED) send it to dns.lookup for a while; a name's own failure does not", async () => {
  let t = 0, cares = 0, fell = 0, mode = "refused";
  const resolver = () => ({ cancel() {}, resolve4: async () => { cares++; if (mode === "ok") return [PUBLIC]; throw Object.assign(new Error("x"), { code: mode === "refused" ? "ECONNREFUSED" : "ENOTFOUND" }); }, resolve6: async () => { throw Object.assign(new Error("x"), { code: "ENODATA" }); } });
  const r = quickResolve({ resolver, now: () => t, offMs: 1000, fallback: async () => { fell++; return [{ address: PUBLIC, family: 4 }]; } });
  assert.deepEqual(await r("a.app"), [{ address: PUBLIC, family: 4 }]);
  assert.deepEqual([cares, fell], [1, 1]);
  await r("b.app");
  assert.deepEqual([cares, fell], [1, 2], "c-ares left alone while it is off");
  t = 2000; mode = "nx";
  await assert.rejects(r("c.app"), (e) => e.code === "ENOTFOUND");
  assert.deepEqual([cares, fell], [2, 2]);
  mode = "ok";
  assert.deepEqual(await r("d.app"), [{ address: PUBLIC, family: 4 }]);
});

test("\"KET is under construction.\" is a placeholder, also for a page stored before the rule (siteLoreText checks again)", async () => {
  const { sitePlaceholder, siteLoreText } = await import("../lib/site-meta.mjs");
  assert.equal(sitePlaceholder("KET is under construction."), true);
  assert.equal(sitePlaceholder("Our site is currently under construction, check back soon"), true);
  assert.equal(sitePlaceholder("A city under siege by giant crabs and the dog that saves it"), false);
  assert.equal(siteLoreText({ state: "ok", text: "KET is under construction.", host: "ket.fun", title: "KET" }, { name: "KET", symbol: "KET" }), null);
});
