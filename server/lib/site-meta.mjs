// LORE_SITE (the lore-headers design 2, docs in server/README.md): the words a coin's linked website says of itself, read
// from its <head> only: `meta name="description"`, else `og:description`, else `twitter:description` (25 characters and 4
// words at least), with its <title> and `og:site_name` for the name test. Never body text, never a script run, never a
// cookie sent or kept.
//
// One reader for the whole server, in the manner of lib/xposts.mjs: urls wait in one line on its own queue (never inside a
// page build: a build only asks, want()), at most SITE_CONCURRENCY fetches at once and one per host, at most
// SITE_PER_HOST_DAILY per host and `daily` (SITE_DAILY) per UTC day in all (kv siteCalls; every fetch counts, whatever the
// answer). What was read is kept in sqlite (`site_meta`, keyed by url) with a small in-memory copy in front:
// - ok (a text that is no placeholder): kept SITE_KEEP_OK_S, then read again when asked;
// - empty (no usable meta, not html) or placeholder (a site builder's default, "Coming soon", a parked or for-sale page, a
//   bot wall, a 4xx, text equal to the title or the domain): read again after 1 h, 6 h and 24 h, then left;
// - unreachable (DNS, TLS, timeout, 5xx, 429): read again after 15 min, 2 h and 24 h, then left;
// - refused (the address or a redirect is not allowed: not https on port 443, userinfo, an IP literal, a name that
//   resolves to a non-public address): never read again.
//
// Safe fetching (SSRF, OWASP "arbitrary URL"): https only (http is rewritten to https), port 443 only, no userinfo, no
// IP-literal host; the host is resolved and every answer must be public (lib/net.mjs HostGuard: IPv4-mapped and NAT64
// addresses judged as IPv4), and the connection is pinned to the vetted address (pinnedFetch: DNS rebinding cannot switch
// it). Redirects are followed by hand, at most SITE_REDIRECTS, every hop checked again (guardedFetch). SITE_TIMEOUT_MS in
// all and SITE_CONNECT_MS to connect; at most SITE_MAX_BYTES read (reading stops at </head>); text/html only. A plain
// user-agent that names the site. The text is cleaned (entities decoded, tags and control characters stripped) and capped
// at SITE_TEXT_MAX characters; it is a stranger's text, always drawn as text, and the page never links it.
// An x.com / twitter.com status link in the website field is no site: lib/narrative.mjs postOf hands it to the X post
// reader already. Social and media hosts stay chips (siteUrlOf).
import { performance } from "node:perf_hooks";
import { HostGuard, guardedFetch, pinnedFetch, quickResolve, ownAddresses } from "./net.mjs";

export const SITE_UA = "Spore (+https://sporepad.com)";
export const SITE_TIMEOUT_MS = 5_000, SITE_CONNECT_MS = 3_000, SITE_MAX_BYTES = 256 * 1024, SITE_REDIRECTS = 3;
export const SITE_TEXT_MAX = 300, SITE_TITLE_MAX = 200, SITE_NAME_MAX = 100;
/** A meta text needs this much to be read at all (the design: 25 characters, 4 words). */
export const SITE_MIN_CHARS = 25, SITE_MIN_TEXT_WORDS = 4;
export const SITE_STATES = Object.freeze(["ok", "empty", "placeholder", "unreachable", "refused"]);
export const SITE_KEEP_OK_S = 7 * 86_400;
/** When an empty or placeholder page is read again (s after its 1st, 2nd, 3rd read); after the 4th it is left. */
export const SITE_RETRY_EMPTY_S = Object.freeze([3_600, 21_600, 86_400]);
/** The same for an unreachable one. */
export const SITE_RETRY_UNREACHABLE_S = Object.freeze([900, 7_200, 86_400]);
export const SITE_CONCURRENCY = 2, SITE_PER_HOST_DAILY = 6, SITE_WAITING = 60;
/** At most this many urls of one domain (siteDomainOf) wait in the line at once. */
export const SITE_WAITING_PER_DOMAIN = 3;
/** A name lookup of the reader: c-ares, A and AAAA side by side, this long and one try (never the shared threadpool). */
export const SITE_DNS_MS = 1_500;
/** Rows kept: those fetched in the last SITE_KEEP_S, at most SITE_MAX_ROWS (the oldest go); checked every SITE_PRUNE_MS. */
export const SITE_KEEP_S = 30 * 86_400, SITE_MAX_ROWS = 50_000, SITE_PRUNE_MS = 3_600_000;
export const SITE_LRU = 5_000;
/** Recent site texts kept for health `lore.site.read` (what was stored, whatever a coin's ladder makes of it). */
export const SITE_RING = 16;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------- addresses (pure)
// Hosts that are never a coin's own site: social and media pages, launchpads, explorers and link pages (they stay chips).
const NOT_SITE_RE = /(?:^|\.)(?:x\.com|twitter\.com|t\.co|t\.me|telegram\.(?:me|org|dog)|tiktok\.com|youtube\.com|youtu\.be|reddit\.com|instagram\.com|facebook\.com|fb\.com|discord\.(?:gg|com)|github\.com|github\.io|wikipedia\.org|linktr\.ee|medium\.com|pump\.fun|dexscreener\.com|birdeye\.so|solscan\.io|gmgn\.ai|padre\.gg|axiom\.trade|tinyastro\.io|bullx\.(?:io|com)|explorer\.solana\.com|solanabeach\.io|orb\.helius\.dev|solana\.fm|trojan\.app|bloombot\.app|defined\.fi|meteora\.ag|geckoterminal\.com|dextools\.io|jup\.ag|raydium\.io|letsbonk\.fun|bonk\.fun|threads\.net|bsky\.app|twitch\.tv|kick\.com|substack\.com|google\.com|apple\.com|amazon\.com)$/;
const X_HOST_RE = /(?:^|\.)(?:x|twitter)\.com$/;
const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const LOCAL_NAME_RE = /(?:^|\.)(?:localhost|local|internal|lan|home|arpa|corp|intranet|test|invalid|example)$/;

/**
 * The domain a host counts under for the reader's per-host rules (one at a time, SITE_PER_HOST_DAILY, the line's share):
 * its last two labels, three under a two-letter country code's common second level (example.co.uk) and under a shared
 * host that gives every customer a name of its own (name.vercel.app, name.pages.dev): one person's wildcard
 * a1.evil.tld, a2.evil.tld… is one domain, two sites on vercel.app are two.
 */
const SHARED_SUFFIX_RE = /^(?:vercel\.app|netlify\.app|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|onrender\.com|herokuapp\.com|fly\.dev|railway\.app|up\.railway\.app|replit\.app|repl\.co|lovable\.app|bolt\.host|netlify\.com|wixsite\.com|carrd\.co|framer\.website|framer\.ai|framer\.app|webflow\.io|notion\.site|super\.site|gitbook\.io|glitch\.me|surge\.sh|azurewebsites\.net|azurestaticapps\.net|blogspot\.com|wordpress\.com|myshopify\.com|square\.site|weebly\.com|mypinata\.cloud|on-fleek\.app|4everland\.app|w3s\.link|ipfs\.dweb\.link|eth\.limo|eth\.link|amplifyapp\.com|cloudfront\.net|github\.io|gitlab\.io|start\.page|my\.canva\.site|canva\.site|hostinger\.com|godaddysites\.com|wpcomstaging\.com|deno\.dev|vercel\.dev|ngrok\.app|ngrok-free\.app|ngrok\.io)$/;
const CC_SLD_RE = /^(?:co|com|net|org|gov|edu|ac|or|ne|go|gen|biz|info|ltd|plc|me|nom|sch)$/;
export function siteDomainOf(host) {
  const h = String(host ?? "").toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  const l = h.split(".");
  if (l.length <= 2) return h;
  let n = 2;
  if (l.at(-1).length === 2 && CC_SLD_RE.test(l.at(-2))) n = 3;
  for (let k = Math.min(l.length - 1, 4); k >= 2; k--) if (SHARED_SUFFIX_RE.test(l.slice(-k).join("."))) { n = Math.max(n, k + 1); break; }
  return l.slice(-Math.min(n, l.length)).join(".");
}

/**
 * Whether one address may be fetched (every hop of a fetch is asked): https, port 443 (or none), no userinfo, a host
 * name of letters, digits, dots and hyphens (punycode for others) with a dot in it, no IP literal and no local name.
 */
export function siteUrlAllowed(url) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  if (u.port !== "" && u.port !== "443") return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host.startsWith("[") || host.includes(":") || /^\d+(?:\.\d+){0,3}$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return false;
  if (/^[\d.]+$/.test(host) || /(?:^|\.)\d+$/.test(host)) return false; // a numeric last label is an address, not a name
  return NAME_RE.test(host) && host.length <= 253 && !LOCAL_NAME_RE.test(host);
}

/**
 * What a coin's website field is: `{ kind: "site", url, host }` (a plain site: the url to read, without its #fragment,
 * http rewritten to https), `{ kind: "xpost" }` (an x.com status link: the X post reader's), `{ kind: "social", host }`
 * (a social or media page: stays a chip), `{ kind: "refused", host }` (a site that may not be fetched: userinfo, another
 * port, an IP literal, a local name), or null (no web link). Read from the address alone.
 */
export function siteUrlOf(website) {
  if (typeof website !== "string") return null;
  const raw = website.trim();
  if (!raw || raw.length > 2048) return null;
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || (!host.includes(".") && !host.startsWith("["))) return null;
  if (X_HOST_RE.test(host) && /\/status(?:es)?\/\d/.test(u.pathname)) return { kind: "xpost" };
  if (NOT_SITE_RE.test(host)) return { kind: "social", host: host.slice(0, 80) };
  const wasHttp = u.protocol === "http:";
  if (wasHttp) { if (u.port === "80") u.port = ""; u.protocol = "https:"; }
  u.hash = "";
  const url = u.toString();
  if (!siteUrlAllowed(url) || url.length > 300) return { kind: "refused", host: host.slice(0, 80) };
  return { kind: "site", url, host: host.replace(/^www\./, "") };
}

// ---------------------------------------------------------------- the page's head (pure)
const NAMED = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", mdash: "—", ndash: "–", middot: "·", bull: "•", copy: "©", reg: "®", trade: "™", laquo: "«", raquo: "»" };
/** Entities decoded, tags and control / invisible characters stripped, white space folded, cut to `max` characters at a word. */
export function cleanSiteText(s, max = SITE_TEXT_MAX) {
  if (typeof s !== "string") return "";
  let t = (s.length > 16_384 ? s.slice(0, 16_384) : s).replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,8});?/gi, (m, e) => {
    if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : " "; } catch { return " "; } }
    return NAMED[e.toLowerCase()] ?? m;
  });
  t = t.replace(/<[^<>]*>/g, " ").replace(/[<>]/g, " ").replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim();
  const cs = [...t];
  if (cs.length <= max) return t;
  const cut = cs.slice(0, max - 1).join(""), at = cut.lastIndexOf(" ");
  return `${(at > max / 2 ? cut.slice(0, at) : cut).trimEnd()}…`;
}
// The head is a stranger's text: every scan below is linear in its length (no regex may start again at each character
// of a tag that is never closed: a 256 KB `<meta aaaa…` or a run of unclosed `<!--` stalled the main thread for seconds
// to a minute). Openers are found by a global regex from a moving index, their ends by one search from there; a tag or
// block that never closes ends the head.
/** Characters of a head that are parsed at most (what readHead kept, SITE_MAX_BYTES, is never more than this anyway). */
export const SITE_PARSE_MAX = SITE_MAX_BYTES;
/** A meta tag longer than this is skipped; at most SITE_META_MAX meta tags are looked at. */
export const SITE_META_TAG_MAX = 2_048, SITE_META_MAX = 64;
const attrsOf = (tag) => {
  const out = {};
  // the lookbehind stops a match starting inside a name (that restart was the backtracking)
  for (const m of tag.matchAll(/(?<![-a-zA-Z0-9_:.])([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
    const k = m[1].toLowerCase();
    if (!(k in out)) out[k] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return out;
};
const CLOSE = { "<!--": /-->/g, script: /<\/script\s*>/gi, style: /<\/style\s*>/gi };
/** The head without comments, scripts and styles (each a space); an unclosed one cuts the rest. Linear. */
function stripBlocks(s) {
  const open = /<!--|<(script|style)\b/gi;
  let out = "", at = 0;
  for (;;) {
    open.lastIndex = at;
    const m = open.exec(s);
    if (!m) return out + s.slice(at);
    out += `${s.slice(at, m.index)} `;
    const close = CLOSE[m[1] ? m[1].toLowerCase() : "<!--"];
    close.lastIndex = m.index + m[0].length;
    const c = close.exec(s);
    if (!c) return out;
    at = c.index + c[0].length;
  }
}
/** `{ title, description, og, twitter, siteName }` of an html document's head (linear scans over the tags; no script is run). */
export function parseHead(html) {
  const out = { title: "", description: "", og: "", twitter: "", siteName: "" };
  if (typeof html !== "string") return out;
  const src = html.length > SITE_PARSE_MAX ? html.slice(0, SITE_PARSE_MAX) : html;
  const end = src.search(/<\/head\s*>|<body[\s>]/i);
  const head = stripBlocks(end > 0 ? src.slice(0, end) : src);
  const to = /<title\b/i.exec(head);
  if (to) {
    const gt = head.indexOf(">", to.index);
    if (gt >= 0) {
      const tc = /<\/title\s*>/i, rest = head.slice(gt + 1), c = tc.exec(rest);
      if (c) out.title = cleanSiteText(rest.slice(0, Math.min(c.index, 4 * SITE_TITLE_MAX)), SITE_TITLE_MAX);
    }
  }
  const metaRe = /<meta\b/gi;
  for (let n = 0, at = 0; n < SITE_META_MAX; n++) {
    metaRe.lastIndex = at;
    const mo = metaRe.exec(head);
    if (!mo) break;
    const gt = head.indexOf(">", mo.index);
    if (gt < 0) break; // never closed: the head ends here
    at = gt + 1; // the tag is everything up to its first '>' (as the browser reads it): never looked into again
    if (gt - mo.index > SITE_META_TAG_MAX) continue;
    const a = attrsOf(head.slice(mo.index, gt + 1)), key = (a.name ?? a.property ?? a.itemprop ?? "").toLowerCase().trim(), v = a.content;
    if (typeof v !== "string") continue;
    if (key === "description" && !out.description) out.description = cleanSiteText(v);
    else if (key === "og:description" && !out.og) out.og = cleanSiteText(v);
    else if (key === "twitter:description" && !out.twitter) out.twitter = cleanSiteText(v);
    else if (key === "og:site_name" && !out.siteName) out.siteName = cleanSiteText(v, SITE_NAME_MAX);
  }
  return out;
}
const wordCount = (s) => (String(s ?? "").match(/[\p{L}\p{N}]+/gu) ?? []).length;
const fold = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "");
// Site-builder defaults, empty templates, parked and for-sale pages, bot walls, hosting errors.
const PLACEHOLDER_RE = /^(?:vite\s*\+\s*react(?:\s*\+\s*ts)?|create\s+next\s+app|generated\s+by\s+create\s+next\s+app|react\s+app|web\s+site\s+created\s+using\s+create-react-app|lovable\s+(?:app|generated\s+project)|bolt|v0\s+app|my\s+(?:app|site|website|blog|project)|coming\s+soon|launching\s+soon|under\s+construction|website\s+coming\s+soon|just\s+a\s+moment|attention\s+required|access\s+denied|forbidden|(?:404|403|500|502|503)(?:\s|:|$)|not\s+found|page\s+not\s+found|site\s+not\s+found|deployment\s+not\s+found|welcome\s+to\s+nginx|index\s+of|default\s+(?:web\s+)?page|hello\s+world|lorem\s+ipsum)/i;
const PLACEHOLDER_ANY_RE = /(?<![\p{L}\p{N}])(?:(?:is|are|site|website|page|currently|still)\s+(?:currently\s+|still\s+)?under\s+construction|(?:this|the)\s+domain\s+(?:name\s+)?(?:is|may\s+be)\s+for\s+sale|domain\s+(?:is\s+)?for\s+sale|buy\s+this\s+domain|parked\s+(?:free|domain|by)|domain\s+parking|is\s+parked|created\s+(?:with|using|by)\s+(?:wix|squarespace|webflow|framer|carrd|lovable|bolt|replit|vercel|create-react-app)|(?:built|made|generated)\s+(?:with|by|using|on)\s+(?:wix|squarespace|webflow|framer|carrd|lovable|bolt|replit|vercel|v0|next\.?js|vite|react)|checking\s+your\s+browser|enable\s+javascript\s+(?:and\s+cookies\s+)?to\s+continue|you\s+need\s+to\s+enable\s+javascript|lorem\s+ipsum)(?![\p{L}\p{N}])/iu;
/** Whether `text` is a placeholder: a builder's default, "Coming soon", a parked page, a bot wall, a 404, or the title or domain again. */
export function sitePlaceholder(text, { title = "", siteName = "", host = "" } = {}) {
  const t = String(text ?? "").trim();
  if (!t) return true;
  if (PLACEHOLDER_RE.test(t) || PLACEHOLDER_ANY_RE.test(t)) return true;
  const f = fold(t), h = String(host ?? "").toLowerCase().replace(/^www\./, "");
  return [title, siteName, h, h.split(".")[0]].some((x) => { const y = fold(x); return y.length > 0 && f === y; });
}
/** The text a page's head offers: its meta description, else og:description, else twitter:description, the first with SITE_MIN_CHARS characters and SITE_MIN_TEXT_WORDS words; "" for none. */
export function pickSiteText(h) {
  for (const t of [h?.description, h?.og, h?.twitter]) if (typeof t === "string" && [...t].length >= SITE_MIN_CHARS && wordCount(t) >= SITE_MIN_TEXT_WORDS) return t;
  return "";
}

/**
 * The name test, per coin: its whole name or its ticker (letters and digits only, 3 at least) inside a label of the site's
 * domain (the last label left out), or inside its <title> or og:site_name. A famous site a coin links (a news page, a
 * company's) fails it and stays a chip.
 */
export function siteNamed(rec, { name = "", symbol = "" } = {}) {
  const toks = [fold(name), fold(String(symbol ?? "").replace(/^\$+/, ""))].filter((x) => x.length >= 3);
  if (!toks.length || !rec) return false;
  const labels = String(rec.host ?? "").toLowerCase().replace(/^www\./, "").split(".").slice(0, -1).map(fold);
  const words = [fold(rec.title), fold(rec.siteName)];
  return toks.some((t) => labels.some((l) => l.includes(t)) || words.some((w) => w.includes(t)));
}
/** What a coin's ladder may quote of a stored page (lib/coin-lines.mjs loreLine `f.site`): `{ text, host }` for an "ok" page that passes the name test, else null. */
export function siteLoreText(rec, coin) {
  if (!rec || rec.state !== "ok" || typeof rec.text !== "string" || !rec.text || !siteNamed(rec, coin)) return null;
  // a page stored before a placeholder rule was added is checked again here, so it never heads a card
  if (sitePlaceholder(rec.text, { title: rec.title ?? "", siteName: rec.siteName ?? "", host: rec.host ?? "" })) return null;
  return { text: rec.text, host: String(rec.host ?? "").slice(0, 80) };
}

// ---------------------------------------------------------------- one read (no state)
const ACCEPT_HTML = /^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i;
/** Reads at most `max` bytes of a body, stopping early once the head has ended; the rest is let go. */
async function readHead(res, max, signal) {
  const reader = res.body?.getReader?.();
  if (!reader) return "";
  const dec = new TextDecoder("utf-8", { fatal: false });
  let n = 0, text = "";
  try {
    while (n < max) {
      if (signal?.aborted) throw signal.reason ?? new Error("aborted");
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.byteLength > max - n ? value.subarray(0, max - n) : value;
      n += chunk.byteLength;
      const part = dec.decode(chunk, { stream: true });
      text += part;
      // only the new part (and the few characters before it a tag may straddle) is looked at: a body sent in tiny pieces
      // must not make this quadratic
      if (/<\/head\s*>|<body[\s>]/i.test(text.slice(Math.max(0, text.length - part.length - 16)))) break;
    }
  } finally { try { await reader.cancel(); } catch { /* let go */ } }
  return text + dec.decode();
}

/**
 * The guard of the site reader: every answer public and none of this machine's own addresses (or its IPv6 /64), names
 * looked up by c-ares (SITE_DNS_MS, one try, cancelled at the read's deadline), never the threadpool's getaddrinfo.
 */
export function siteGuard() { return new HostGuard({ resolve: quickResolve({ timeoutMs: SITE_DNS_MS, tries: 1 }), deny: ownAddresses() }); }
const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, ""); } catch { return null; } };

/**
 * One read of `url`: `{ state, text, title, siteName, host, finalHost, why }` (`host`: the host of `url`, the one the coin
 * links, which the name test and the label use; `finalHost`: where the last hop went; `why`: a short reason, kept out of
 * public health). Never throws. A redirect onto a social, media or link page (a host that stays a chip) makes the page
 * "empty". `guard` (HostGuard), `fetchImpl` (pinnedFetch's shape) and the limits are injectable for tests; `signal`
 * ends it early (stopping). `timeoutMs` covers everything, the name lookups included.
 */
export async function readSite(url, { guard = siteGuard(), fetchImpl = pinnedFetch, timeoutMs = SITE_TIMEOUT_MS, connectMs = SITE_CONNECT_MS, maxBytes = SITE_MAX_BYTES, signal = null } = {}) {
  const linked = hostOf(url);
  const out = (state, why, x = {}) => ({ state, text: x.text ?? null, title: x.title ?? null, siteName: x.siteName ?? null, host: linked, finalHost: x.host ?? null, why });
  if (!siteUrlAllowed(url)) return out("refused", "address not allowed");
  const timeout = AbortSignal.timeout(timeoutMs), sig = signal ? AbortSignal.any([timeout, signal]) : timeout;
  let res, final, notSite = null;
  const allow = (u) => {
    if (!siteUrlAllowed(u)) return false;
    const h = hostOf(u);
    if (h && NOT_SITE_RE.test(h)) { notSite = h; return false; }
    return true;
  };
  try {
    ({ res, url: final } = await guardedFetch(url, { headers: { "user-agent": SITE_UA, accept: "text/html,application/xhtml+xml;q=0.9", "accept-language": "en" }, signal: sig, connectTimeoutMs: connectMs }, { allow, guard, fetchImpl, maxRedirects: SITE_REDIRECTS }));
  } catch (e) {
    const m = String(e?.message ?? e);
    if (notSite && /^blocked url/.test(m)) return out("empty", "redirects to a social or link page", { host: notSite });
    if (/^(?:blocked url|refusing)/.test(m)) return out("refused", m.slice(0, 120));
    if (timeout.aborted) return out("unreachable", `no answer within ${timeoutMs} ms`);
    if (/^too many redirects/.test(m)) return out("unreachable", "too many redirects");
    return out("unreachable", (e?.code ?? m).toString().slice(0, 120));
  }
  let host = null;
  try { host = new URL(final).hostname.toLowerCase().replace(/^www\./, ""); } catch { host = null; }
  const status = Number(res.status);
  const drop = () => { try { res.body?.cancel?.().catch?.(() => {}); } catch { /* nothing to drain */ } };
  if (status === 429 || status >= 500) { drop(); return out("unreachable", `HTTP ${status}`, { host }); }
  if (status >= 400) { drop(); return out("placeholder", `HTTP ${status}`, { host }); }
  if (status < 200 || status > 299) { drop(); return out("empty", `HTTP ${status}`, { host }); }
  if (!ACCEPT_HTML.test(res.headers.get("content-type") ?? "")) { drop(); return out("empty", "not html", { host }); }
  let html;
  try { html = await readHead(res, maxBytes, sig); } catch { return out("unreachable", timeout.aborted ? `no answer within ${timeoutMs} ms` : "body cut", { host }); }
  const h = parseHead(html), text = pickSiteText(h), x = { title: h.title || null, siteName: h.siteName || null, host };
  if (!text) return out("empty", "no meta description", x);
  if (sitePlaceholder(text, { title: h.title, siteName: h.siteName, host: linked }) || (host && host !== linked && sitePlaceholder(text, { host }))) return out("placeholder", "placeholder text", { ...x, text });
  return out("ok", null, { ...x, text });
}

// ---------------------------------------------------------------- the reader
export class SiteMeta {
  /**
   * `daily`: fetches a UTC day (SITE_DAILY; 0 = no cap); `db`: where the pages (site_meta) and the day's count (kv
   * siteCalls) are kept, null = memory only. `read` (readSite's shape), `now` (ms) and `log` are injectable for tests.
   */
  constructor({ daily = 1500, perHostDaily = SITE_PER_HOST_DAILY, concurrency = SITE_CONCURRENCY, db = null, now = Date.now, log = console, read = readSite, guard = null } = {}) {
    this.daily = daily; this.perHostDaily = perHostDaily; this.concurrency = Math.max(1, concurrency); this.db = db; this.now = now; this.log = log; this.read = read;
    this.guard = guard ?? siteGuard();
    this.queue = []; this.inFlight = new Map(); // url → domain (siteDomainOf)
    this.lru = new Map();
    let saved = null;
    try { saved = db?.kvGet("siteCalls", null) ?? null; } catch { /* a fresh count */ }
    const day = this.#day();
    this.budget = saved && saved.day === day && Number.isFinite(saved.used) ? { day, used: saved.used } : { day, used: 0 };
    this.hostDay = new Map(); // domain (siteDomainOf) → fetches today (memory only)
    this.ac = new AbortController(); this.started = false; this.stopped = false; this.idleWaiters = [];
    this.stats = { asked: 0, queued: 0, calls: 0, ok: 0, empty: 0, placeholder: 0, unreachable: 0, refused: 0, busy: 0, budget: 0, hostCap: 0, domainBusy: 0, errors: 0, pruned: 0, lastError: null, lastMs: null, maxMs: 0 };
    this.recent = []; // the last SITE_RING stored texts { url, host, state, text }
    this.countsAt = 0; this.counts = null;
    this.storedListeners = []; // addStored: told `(url, state)` after each stored read (the New list, POST_PUSH)
  }
  /**
   * Adds `fn(url, state)`, told after every read is stored (whatever its state), in the order added; returns its remover.
   * A listener that throws is skipped; the read stays stored. (POST_PUSH: the New list is built again at once while
   * read, instead of at its next ask, when a listed coin's site text came.)
   */
  addStored(fn) {
    if (typeof fn !== "function") return () => {};
    this.storedListeners.push(fn);
    return () => { const i = this.storedListeners.indexOf(fn); if (i >= 0) this.storedListeners.splice(i, 1); };
  }
  #day() { return Math.floor(this.now() / DAY_MS); }
  #nowS() { return Math.floor(this.now() / 1000); }
  #rollDay() { const day = this.#day(); if (day !== this.budget.day) { this.budget = { day, used: 0 }; this.hostDay.clear(); } }
  #save() { try { this.db?.kvSet("siteCalls", this.budget); } catch { /* kept in memory */ } }
  start() {
    if (this.started || this.stopped) return this;
    this.started = true; this.prune();
    this.pruneTimer = setInterval(() => this.prune(), SITE_PRUNE_MS); this.pruneTimer.unref?.();
    return this;
  }
  stop() {
    if (this.stopped) return;
    this.stopped = true; clearInterval(this.pruneTimer); this.queue.length = 0; this.#save(); this.ac.abort(new Error("stopping")); this.#wake();
  }
  #wake() { if (!this.inFlight.size && !this.queue.length) for (const r of this.idleWaiters.splice(0)) r(); }
  /** Resolves when nothing is read and nothing waits (tests). */
  idle() { return !this.inFlight.size && !this.queue.length ? Promise.resolve() : new Promise((r) => this.idleWaiters.push(r)); }
  prune() {
    let n = 0;
    try { n = this.db?.sitePrune?.(this.#nowS() - SITE_KEEP_S, SITE_MAX_ROWS) ?? 0; if (n) { this.stats.pruned += n; this.lru.clear(); } } catch (e) { this.log.warn?.(`sites: prune failed: ${String(e?.message ?? e).slice(0, 160)}`); }
    return n;
  }
  #remember(r) { this.lru.delete(r.url); this.lru.set(r.url, r); while (this.lru.size > SITE_LRU) this.lru.delete(this.lru.keys().next().value); }
  /** The stored page of `url` (`{ url, host, state, text, title, siteName, fetchedAt, tries, nextAt }`, unix s; nextAt 0 = never again), or null. Memory, else one primary-key read; read only. */
  look(url) {
    if (typeof url !== "string") return null;
    const m = this.lru.get(url);
    if (m) return m;
    let r = null;
    try { r = this.db?.siteGet?.(url) ?? null; } catch { r = null; }
    if (r && SITE_STATES.includes(r.state)) { this.#remember(r); return r; }
    return null;
  }
  /** Whether `url` waits or is being read now. */
  pending(url) { return this.inFlight.has(url) || this.queue.some((x) => x.url === url); }
  /**
   * What want(url) would answer now, counting nothing and queueing nothing: "queued" (it waits or is being read), "ok"
   * (it would join the line), "cached", "done", "busy" (the line, or its domain's share of it, is full), "budget" (the
   * day's fetches are spent), "hostCap" (its domain had SITE_PER_HOST_DAILY reads today), "stopped".
   */
  #verdict(url, host) {
    if (this.stopped || typeof url !== "string" || !url) return { v: "stopped" };
    const r = this.look(url), nowS = this.#nowS();
    if (r) { if (!r.nextAt) return { v: "done" }; if (r.nextAt > nowS) return { v: "cached" }; }
    if (this.pending(url)) return { v: "queued" };
    const h = (host || hostOf(url) || "").replace(/^www\./, "");
    if (!h) return { v: "stopped" };
    const domain = siteDomainOf(h);
    if (this.queue.length >= SITE_WAITING) return { v: "busy" };
    if (this.queue.reduce((n, x) => n + (x.domain === domain), 0) >= SITE_WAITING_PER_DOMAIN) return { v: "busy", domain: true };
    this.#rollDay();
    if (this.daily > 0 && this.budget.used + this.queue.length >= this.daily) return { v: "budget" };
    if ((this.hostDay.get(domain) ?? 0) >= this.perHostDaily) return { v: "hostCap" };
    return { v: "ok", host: h, domain };
  }
  /**
   * Whether `url` is read or will be soon: it waits or is being read, or asking for it now would put it in the line (not
   * stored or due again, room in the line, the day's and its domain's reads not spent). What "No story told yet" needs.
   */
  willRead(url, host = null) { const { v } = this.#verdict(url, host); return v === "queued" || v === "ok"; }
  /**
   * Asks for `url` (a siteUrlOf `site` url): "ok" (it joined the line), "cached" (stored, not due again), "done" (stored and
   * never read again), "queued", "busy" (the line, or its domain's share of SITE_WAITING_PER_DOMAIN, is full), "budget"
   * (the day's fetches are spent), "hostCap" (its domain was read SITE_PER_HOST_DAILY times today), "stopped". Cheap: a
   * page build may ask; the read itself runs on the reader's own line.
   */
  want(url, host = null) {
    if (this.stopped || typeof url !== "string" || !url) return "stopped";
    this.stats.asked++;
    const got = this.#verdict(url, host);
    if (got.v === "busy") { this.stats.busy++; if (got.domain) this.stats.domainBusy++; }
    else if (got.v === "budget") this.stats.budget++;
    else if (got.v === "hostCap") this.stats.hostCap++;
    if (got.v !== "ok") return got.v;
    this.queue.push({ url, host: got.host, domain: got.domain });
    this.stats.queued++;
    this.#pump();
    return "ok";
  }
  #pump() {
    while (!this.stopped && this.inFlight.size < this.concurrency && this.queue.length) {
      const busy = new Set(this.inFlight.values());
      const i = this.queue.findIndex((x) => !busy.has(x.domain));
      if (i < 0) return;
      const item = this.queue.splice(i, 1)[0];
      this.#rollDay();
      if (this.daily > 0 && this.budget.used >= this.daily) { this.queue.length = 0; this.stats.budget++; break; }
      if ((this.hostDay.get(item.domain) ?? 0) >= this.perHostDaily) { this.stats.hostCap++; continue; }
      this.inFlight.set(item.url, item.domain);
      this.#fetchOne(item).catch((e) => { this.stats.errors++; this.stats.lastError = String(e?.message ?? e).slice(0, 160); })
        .finally(() => { this.inFlight.delete(item.url); this.#pump(); this.#wake(); });
    }
    this.#wake();
  }
  async #fetchOne({ url, host, domain }) {
    this.budget.used++; this.stats.calls++;
    this.hostDay.set(domain, (this.hostDay.get(domain) ?? 0) + 1);
    if (this.hostDay.size > 20_000) this.hostDay.clear();
    if (this.budget.used % 10 === 0) this.#save();
    const t0 = performance.now();
    let got;
    try { got = await this.read(url, { guard: this.guard, signal: this.ac.signal }); }
    catch (e) { got = { state: "unreachable", why: String(e?.message ?? e).slice(0, 120) }; }
    const ms = Math.round(performance.now() - t0);
    this.stats.lastMs = ms; if (ms > this.stats.maxMs) this.stats.maxMs = ms;
    if (this.stopped) return;
    const state = SITE_STATES.includes(got?.state) ? got.state : "unreachable";
    this.stats[state]++;
    // a read's reason (ECONNREFUSED, a TLS name error…) is never put in health: /api/health is public, and per host it
    // would tell which ports answer at an address a coin's site name points to; only the counts by state are shown

    const prev = this.look(url), nowS = this.#nowS();
    const tries = state === "ok" ? 0 : (prev && prev.state !== "ok" ? prev.tries : 0) + 1;
    const wait = state === "ok" ? SITE_KEEP_OK_S : state === "refused" ? 0 : (state === "unreachable" ? SITE_RETRY_UNREACHABLE_S : SITE_RETRY_EMPTY_S)[tries - 1] ?? 0;
    const rec = {
      url, host: host.slice(0, 80), state, // the host the coin links (the name test and the label), never a redirect's
      text: state === "ok" || state === "placeholder" ? cleanSiteText(got?.text ?? "") || null : null,
      title: got?.title ? cleanSiteText(got.title, SITE_TITLE_MAX) : null, siteName: got?.siteName ? cleanSiteText(got.siteName, SITE_NAME_MAX) : null,
      fetchedAt: nowS, tries, nextAt: wait ? nowS + wait : 0,
    };
    this.#remember(rec);
    try { this.db?.siteSet?.(rec); } catch (e) { this.log.warn?.(`sites: ${host} not stored: ${String(e?.message ?? e).slice(0, 160)}`); }
    this.recent.push({ url, host: rec.host, state, text: rec.text, at: nowS });
    while (this.recent.length > SITE_RING) this.recent.shift();
    for (const fn of this.storedListeners) { try { fn(url, state); } catch { /* a listener never undoes the read */ } }
  }
  /** Health: the day's count, the line, what was read since the start, the stored pages by state (counted at most once a minute) and the last reads. */
  snapshot() {
    this.#rollDay();
    if (this.db?.siteCounts && Date.now() - this.countsAt > 60_000) { try { this.counts = this.db.siteCounts(); this.countsAt = Date.now(); } catch { /* the last count */ } }
    return { daily: this.daily, callsToday: this.budget.used, waiting: this.queue.length, inFlight: this.inFlight.size, stored: this.counts, ...this.stats, dns: this.guard?.resolve?.stats ? { ...this.guard.resolve.stats } : null, recent: this.recent.map((x) => ({ ...x })) };
  }
}
