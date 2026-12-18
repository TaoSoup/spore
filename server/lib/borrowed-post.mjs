// BORROWED_POST=on|off (default on; lib/story-index.mjs #touch, scripts/story-borrowed.mjs): the borrowed-post guard of
// the story index. A launch that links another story's X post joins that story by rule "post"; some launchers paste a
// popular post onto a coin of their own (its own site, its own name) that has nothing to do with it (Snarvel / Tixpad).
// Such a join is HELD (no join, a 'candidate' row with evidence.reason "borrowed_post") when BOTH are true:
//  1. no shared word: the stems of the coin's name, ticker and description (lib/narr-recall.mjs textStemsOf, its stop
//     words; no new list) meet none of the post text's stems or the matched coin's name, ticker and description stems,
//     and the coin's squashed name (twinPart, 3+ characters) is not inside the squashed post text ("DogWifHat" in "dog
//     wif hat" is shared);
//  2. an own separate website: the coin's raw website has a host that is no social / launchpad / link host (SOCIAL_HOSTS)
//     and differs from the matched coin's website host and from every host the post links (its read link and the
//     addresses in its text).
// Not decidable (no hold): the matched coin is not known (an old key row without a mint), the coin has no words of its
// own, the post has no words (a picture alone), or the post text is gone ("unknown"). The post text not read yet while the coin has an own separate site:
// "unread" (the post entry is skipped for now; lib/story-index.mjs decides again when the text is stored). Pure.
import { textStemsOf } from "./narr-recall.mjs";
import { urlLabelOf } from "./xposts.mjs";
import { twinPart } from "./stories.mjs";

/** Hosts that are no site of a coin's own: social, launchpads, link pages, trading terminals, explorers and aggregators (a subdomain counts). */
export const SOCIAL_HOSTS = Object.freeze(new Set([
  "x.com", "twitter.com", "t.co", "t.me", "telegram.me", "telegram.dog", "pump.fun", "letsbonk.fun", "bonk.fun", "believe.app", "moonshot.money", "boop.fun",
  "raydium.io", "jup.ag", "meteora.ag", "dexscreener.com", "dextools.io", "birdeye.so", "gmgn.ai", "solscan.io", "solana.fm", "photon-sol.tinyastro.io", "axiom.trade", "bullx.io",
  // trading terminals and explorers: a coin's chart or trade page, never a site of its own
  "padre.gg", "tinyastro.io", "bullx.com", "neo.bullx.io", "explorer.solana.com", "solanabeach.io", "orb.helius.dev", "trojan.app", "bloombot.app", "geckoterminal.com", "defined.fi",
  "coingecko.com", "coinmarketcap.com", "linktr.ee", "beacons.ai", "bio.link", "solo.to", "lnk.bio", "taplink.cc", "allmylinks.com",
  "discord.gg", "discord.com", "instagram.com", "facebook.com", "fb.com", "threads.net", "tiktok.com", "youtube.com", "youtu.be", "reddit.com", "twitch.tv",
  "kick.com", "github.com", "medium.com", "substack.com", "warpcast.com", "bsky.app", "truthsocial.com", "linkedin.com", "snapchat.com", "pinterest.com",
  "rumble.com", "soundcloud.com", "spotify.com", "google.com", "docs.google.com", "drive.google.com", "notion.site", "gitbook.io", "imgur.com", "ipfs.io",
]));
/** The host of an address (lower case, no "www."), or null. */
export function hostOf(u) {
  if (typeof u !== "string" || !u.trim()) return null;
  const l = urlLabelOf(u.trim());
  if (!l) return null;
  const h = l.split(/[/?]/)[0].replace(/^(?:m|mobile)\./, "");
  return h || null;
}
/** The coin's own separate site host (no social / launchpad / link host), or null. */
export function ownSiteHost(website) {
  const h = hostOf(website);
  if (!h) return null;
  for (const s of SOCIAL_HOSTS) if (h === s || h.endsWith(`.${s}`)) return null;
  return h;
}
const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+/gi;
const BARE_RE = /(?<![@\w.-])((?:[a-z0-9-]+\.)+[a-z]{2,12})(?=[/\s]|$)/gi;
/** The hosts a text names: its http(s) addresses and bare domains ("snarvel.com"), at most 20. */
export function hostsInText(text) {
  const out = new Set();
  if (typeof text !== "string" || !text) return out;
  for (const m of text.matchAll(URL_RE)) { const h = hostOf(m[0]); if (h) out.add(h); if (out.size >= 20) return out; }
  for (const m of text.matchAll(BARE_RE)) { const h = hostOf(m[1]); if (h && /[a-z]/i.test(h.split(".").pop())) out.add(h); if (out.size >= 20) return out; }
  return out;
}
const words = (r) => [r?.name, r?.symbol, r?.description].filter((x) => typeof x === "string" && x).join(" ");

/**
 * The guard's verdict on one "post" join: `coin` and `key` are coin_file rows ({ name, symbol, description, website }; `key`
 * the coin the post key matched, null when not known), `postText` the post's stored text (null: not read), `postPending`
 * whether it may still be read (else gone), `postHosts` the hosts the post links (Set or array). Returns `{ verdict:
 * "hold" | "keep" | "unknown" | "unread", why, site?, keySite? }`.
 */
export function borrowedVerdict({ coin, key, postText = null, postPending = false, postHosts = [] }) {
  if (!coin || !key) return { verdict: "unknown", why: "no_matched_coin" };
  const site = ownSiteHost(coin.website);
  if (!site) return { verdict: "keep", why: "no_own_site" };
  const keySite = hostOf(key.website);
  if (keySite === site) return { verdict: "keep", why: "same_site", site, keySite };
  if (typeof postText !== "string") return postPending ? { verdict: "unread", why: "post_unread", site, keySite } : { verdict: "unknown", why: "post_gone", site, keySite };
  // a post of no words (a picture alone, an emoji) says nothing to compare with
  if (!/[\p{L}\p{N}]/u.test(postText)) return { verdict: "unknown", why: "post_no_words", site, keySite };
  const A = textStemsOf(words(coin));
  if (!A.length) return { verdict: "unknown", why: "no_words", site, keySite };
  const hosts = postHosts instanceof Set ? postHosts : new Set(postHosts);
  for (const h of hostsInText(postText)) hosts.add(h);
  if (hosts.has(site)) return { verdict: "keep", why: "post_links_site", site, keySite };
  const B = new Set([...textStemsOf(postText), ...textStemsOf(words(key))]);
  if (A.some((s) => B.has(s))) return { verdict: "keep", why: "shared_word", site, keySite };
  const sq = twinPart(postText), nm = twinPart(coin.name), sy = twinPart(coin.symbol);
  if (([...nm].length >= 3 && sq.includes(nm)) || ([...sy].length >= 4 && sq.includes(sy))) return { verdict: "keep", why: "squashed_word", site, keySite };
  // the other way: a long one-piece name built of the post's words ("postquantuminternetmagicmoney" from "POST-QUANTUM magic
  // internet money"): two of its words of 5+ letters inside the squashed name
  if ([...nm].length >= 10) { const inside = new Set(String(postText).toLowerCase().normalize("NFKC").split(/[^\p{L}\p{N}]+/u).filter((w) => [...w].length >= 5 && nm.includes(w))); if (inside.size >= 2) return { verdict: "keep", why: "name_of_post_words", site, keySite }; }
  return { verdict: "hold", why: "borrowed_post", site, keySite };
}
