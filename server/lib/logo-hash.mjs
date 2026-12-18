// Logo identity for STORY_LOGO (lib/story-logo.mjs): pure functions, no I/O.
//  - phashOf: a 64-bit perceptual hash of a logo thumbnail (32 x 32 grey over white, 2-D DCT, the 8 x 8 low corner minus
//    the DC term against its median), the same method as the Dec 18 logo study (scratchpad logohash/hash.mjs), and the grey
//    spread at 8 x 8 (sd < 8: a near-blank picture). As a 16-hex string (hi 32 bits then lo 32 bits).
//  - hamming: bits that differ between two such strings.
//  - logoRefs: what a logo URL names besides itself (no pixels): base58 strings of mint length (a proxy like
//    edge.uxento.io/image/<mint> or a CDN file named after a mint) and the URL a proxy wraps (?url=...: solanatracker,
//    wsrv and the like).
//  - urlKey: one key per picture address: an IPFS address is its CID whatever the gateway, else host (lower case, no
//    "www.") + path + query, no scheme or fragment.
const N = 32;
const COS = new Float64Array(N * N);
for (let u = 0; u < N; u++) for (let x = 0; x < N; x++) COS[u * N + x] = Math.cos(((2 * x + 1) * u * Math.PI) / (2 * N));

/** n x n grey (0..255, alpha composited over white) of an RGBA buffer w x h, by box average. */
export function greyGrid(rgba, w, h, n) {
  const out = new Float64Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const x0 = Math.floor((x * w) / n), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / n));
    const y0 = Math.floor((y * h) / n), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / n));
    let s = 0, c = 0;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
      const i = (yy * w + xx) * 4, a = rgba[i + 3] / 255;
      s += (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) * a + 255 * (1 - a); c++;
    }
    out[y * n + x] = s / c;
  }
  return out;
}
const hex8 = (x) => (x >>> 0).toString(16).padStart(8, "0");
/** `{ hash, sd }`: the 64-bit pHash as 16 hex digits and the grey spread (standard deviation at 8 x 8, rounded). */
export function phashOf(rgba, w, h) {
  if (!rgba || !(w > 0) || !(h > 0) || rgba.length < w * h * 4) throw new Error("logo hash: bad image");
  const g = greyGrid(rgba, w, h, N);
  const tmp = new Float64Array(8 * N), co = [];
  for (let u = 0; u < 8; u++) for (let y = 0; y < N; y++) { let s = 0; for (let x = 0; x < N; x++) s += g[y * N + x] * COS[u * N + x]; tmp[u * N + y] = s; }
  for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) { let s = 0; for (let y = 0; y < N; y++) s += tmp[u * N + y] * COS[v * N + y]; co.push(s); }
  const med = co.slice(1).sort((a, b) => a - b)[31];
  let hi = 0, lo = 0;
  for (let i = 0; i < 64; i++) { const bit = co[i] > med ? 1 : 0; if (i < 32) hi = ((hi << 1) | bit) >>> 0; else lo = ((lo << 1) | bit) >>> 0; }
  const g8 = greyGrid(rgba, w, h, 8);
  const m = g8.reduce((a, b) => a + b, 0) / 64;
  const sd = Math.sqrt(g8.reduce((a, b) => a + (b - m) ** 2, 0) / 64);
  return { hash: hex8(hi) + hex8(lo), sd: Math.round(sd) };
}
const pc = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
/** Bits that differ between two 16-hex hashes (64 when either is not one). */
export function hamming(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== 16 || b.length !== 16) return 64;
  return pc((parseInt(a.slice(0, 8), 16) ^ parseInt(b.slice(0, 8), 16)) >>> 0) + pc((parseInt(a.slice(8), 16) ^ parseInt(b.slice(8), 16)) >>> 0);
}
/** The 5 parts of a hash (4, 3, 3, 3, 3 hex digits): two hashes within 4 bits share at least one part exactly. */
export const hashParts = (h) => [h.slice(0, 4), h.slice(4, 7), h.slice(7, 10), h.slice(10, 13), h.slice(13, 16)];

const B58 = "1-9A-HJ-NP-Za-km-z";
const MINT_RE = new RegExp(`(?<![${B58}])[${B58}]{32,44}(?![${B58}])`, "g");
const CID_RE = /(?:^|[/.])(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58,})(?=$|[/.?#])/;
/** One key per picture address (see the head of this file), or null. */
export function urlKey(url) {
  if (typeof url !== "string" || !url) return null;
  let u;
  try { u = new URL(url.trim()); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const cid = CID_RE.exec(`${host}${u.pathname}`);
  if (cid && (/(^|\.)ipfs\./.test(host) || /\/ipfs\//.test(u.pathname) || host.includes("ipfs") || host.includes("pinata") || host.includes("filebase"))) return `ipfs:${cid[1]}`;
  return `${host}${u.pathname}${u.search}`.slice(0, 400);
}
/**
 * What logo `url` names besides coin `own`: `mints` (base58 strings of mint length, at most 3; the caller keeps those
 * that are known coins) and `inner` (the url a proxy wraps, from a `url=` parameter, as a urlKey; at most 2).
 */
export function logoRefs(url, own = null) {
  const out = { mints: [], inner: [] };
  if (typeof url !== "string" || !url) return out;
  for (const m of url.matchAll(MINT_RE)) { if (m[0] !== own && !out.mints.includes(m[0])) out.mints.push(m[0]); if (out.mints.length >= 3) break; }
  let u = null;
  try { u = new URL(url.trim()); } catch { u = null; }
  if (u) for (const [k, v] of u.searchParams) {
    if (k.toLowerCase() !== "url" || !/^https?:\/\//i.test(v)) continue;
    const key = urlKey(v);
    if (key && !out.inner.includes(key)) out.inner.push(key);
    for (const m of v.matchAll(MINT_RE)) if (m[0] !== own && !out.mints.includes(m[0]) && out.mints.length < 3) out.mints.push(m[0]);
    if (out.inner.length >= 2) break;
  }
  return out;
}
/** The launchpad class of a mint by its vanity ending ('pump', 'bonk', ... ; 'other'): for the default-picture guard. */
export function padOf(mint) {
  if (typeof mint !== "string") return "other";
  const m = /(pump|bonk|moon|bags|boop|ETCH|BLV|ray)$/i.exec(mint);
  return m ? m[1].toLowerCase() : "other";
}
