// LORE_FALLBACK (docs: server/README.md, the lore-headers design slice 1): what is NOT a coin's lore. A card header says
// WHAT a coin is and WHY people care; a short line or sentence that is only about the launch's plumbing says neither:
// - pairing ("not paired???", "wrong pair", "should be paired to usdc", "forgot to launch it under the Catecoin pairing";
//   a plain "paired to X" only in a short line, so "We can finally run 401k paired to SPY for the boomers to retire on"
//   stays lore),
// - a relaunch, redeploy or migration ("Relaunching due to an 8% holder blocking the original"), a new contract address
//   ("New ca in bio"), a community takeover (CTO),
// - fees and wallets ("Sending fees to his dev wallet?", "he has wallet", "0% fees and 50% protocol fee share to holders"),
// - a wrong or correct github ("wrong github bonded", "Wrong git"), a logo, picture, ticker, name or spelling fix ("logo on
//   github", "spelt wrong mb", "SI-01 is the correct name of the project"),
// - "the previous one dumped" ("Previous dumped to absolute oblivion, this one will not").
// Pure: a word check over a stranger's text, nothing read or asked. It decides only what the lore ladder SKIPS
// (lib/coin-lines.mjs loreLine, lib/post-lines.mjs loreQuote); nothing is ever blocked or hidden for it, and a later
// slice may show such a line on its coin's own row. Never a judgement of which coin is "right".

/** A side fact has at most this many words; a longer sentence states more than the plumbing. */
export const SIDE_WORDS_MAX = 16;
/** A plain "paired to X" (without "not", "wrong", "should be") is a side fact only in a line this short. */
export const SIDE_WEAK_WORDS_MAX = 10;

const B0 = String.raw`(?<![\p{L}\p{N}])`, B1 = String.raw`(?![\p{L}\p{N}])`;
const any = (parts) => new RegExp(`${B0}(?:${parts.join("|")})${B1}`, "iu");
const THING = String.raw`(?:logo|pfp|image|img|picture|pic|banner|ticker|symbol|spelling|name)`;
// Always plumbing, in a line of SIDE_WORDS_MAX words or fewer: phrases no news headline uses.
const STRONG_RE = any([
  // pairing
  String.raw`(?:not|never|un|isn['’]?t|wasn['’]?t|ain['’]?t|aint)\s*paired`, String.raw`wrong(?:ly)?\s+pair(?:s|ed|ing)?`, String.raw`pair(?:ed|ing)?\s+wrong(?:ly)?`,
  String.raw`should\s+(?:(?:\d+\s?%|definitely|really|have|of|been)\s+){0,3}(?:be\s+)?(?:paired|under)`, String.raw`forgot\s+to\s+(?:pair|launch\s+(?:it\s+)?(?:under|on|with))`,
  String.raw`(?:no|missing|wrong)\s+pairing`, String.raw`not\s+(?:on|under)\s+(?:usdc|usd1|sol|the\s+right\s+pair)`,
  // new address, takeover
  String.raw`new\s+(?:ca|contract|address|mint|token\s+address)`, String.raw`ca\s+(?:in|on)\s+(?:the\s+)?(?:bio|profile|site|website|tg|telegram)`, String.raw`(?:correct|real|right|official|wrong|old)\s+ca`,
  String.raw`community\s+take\s*-?\s*over`,
  // fees and wallets
  String.raw`fee\s+(?:wallet|share|split|claim|claims|recipient|sharing|pairings?)`, String.raw`(?:dev|creator|deployer|fee|fees)\s+wallet`, String.raw`(?:wrong|correct|right|real)\s+wallet`,
  String.raw`(?:he|she|they|dev|it|creator|deployer)\s+(?:has|have|got)\s+(?:a\s+|his\s+|her\s+|their\s+)?wallet`,
  String.raw`(?:no|without)\s+holder\s+rewards?`,
  // github, logo, picture, ticker, name
  String.raw`(?:wrong|correct|right|real|fake)\s+(?:github|git|repo)`, String.raw`(?:github|git|repo)\s+(?:was|is)\s+(?:wrong|fake|linked)`, String.raw`(?:github|git|repo)\s+linked`,
  // the previous one ("Previous dumped to absolute oblivion"; "old" or "first" alone is no coin: "Old dead tree in the park")
  String.raw`(?:previous|last|original)\s+(?:(?:one|coin|token|ca|launch|deploy)\s+)?(?:was\s+|got\s+|is\s+|has\s+)?(?:dumped|rugged|died|dead|bundled|botted|sniped|hijacked|abandoned)`,
  String.raw`other\s+(?:one|coin|token|ca|launch|deploy)\s+(?:was\s+|got\s+|is\s+|has\s+)?(?:dumped|rugged|bundled|botted|sniped|hijacked|abandoned)`,
]);
// Plumbing only beside a word of a coin's launch (COIN_CTX_RE): news says these words too ("Elon Musk relaunches Vine",
// "SpaceX redeploys Starlink satellites", "Birds migrate south", "OpenAI CTO resigns", "Facebook changed name to Meta",
// "BlackRock's 1% fee ETF", "No risk no reward", "The real contract with the devil").
const CTX_RE = any([
  String.raw`re-?launch(?:es|ed|ing)?`, String.raw`re-?deploy(?:s|ed|ing|ment)?`, String.raw`re-?mint(?:s|ed|ing)?`, String.raw`migrat(?:e|es|ed|ing|ion)`,
  "cto", String.raw`(?:correct|real|right|official|wrong|old)\s+contract`,
  String.raw`(?:no|without)\s+rewards?`,
  `${THING}\\s+(?:is\\s+|was\\s+)?(?:fixed|updated|changed)`, String.raw`(?:fixed|updated|changed)\s+(?:the\s+|our\s+|its\s+)?` + THING,
]);
// A wrong or right name, logo or ticker, or one on the site: plumbing in a short line ("wrong logo lol", "logo on github")
// or beside a word of a launch; "Sir Roger Penrose said Artificial Intelligence is the wrong name" is news.
const MID_RE = any([
  `${THING}\\s+(?:is\\s+|was\\s+)?wrong`, String.raw`(?:wrong|correct|right)\s+` + THING,
  `${THING}\\s+(?:on|in)\\s+(?:the\\s+)?(?:github|git|repo|bio|site|website|tg|telegram)`,
]);
const MID_WORDS_MAX = 6;
// Pump's cashback mode ("no cashback?", "run it on cashback") is plumbing; a product's cashback is what it is ("The
// cashback token for all your purchases", "2% cashback paid in $SOLVEX", "the first debit card with cashback").
const CASHBACK_RE = /(?<![\p{L}\p{N}])cash-?back(?![\p{L}\p{N}])/iu;
const CASHBACK_PRODUCT_RE = /\d+\s?%\s+cash-?back|cash-?back\s+(?:token|card|rewards?\s+on|on\s+(?:every|all|your))|(?:card|purchases?)\s+(?:with|has|have|gets?)\s+(?:\d+\s?%\s+)?cash-?back/iu;
// A sentence that opens with its reason ("With $AMC running on Robinhood again, I'm redeploying it on SOL", "With Nasdaq's
// upcoming 24/5 trading, I'm relaunching NASDANQ paired to QQQ"): the reason is the story, so it is no side fact.
const REASON_LEAD_RE = /^\s*(?:with|since|as|because|now\s+that|after)\s+[^,]{8,},/iu;
/** A word of a coin's launch: what CTX_RE needs beside it ("Panic Dog relaunching due to an 8% holder"). */
const COIN_CTX_RE = new RegExp(String.raw`(?<![\p{L}\p{N}-])(?:ca|coins?|tokens?|projects?|devs?|launch(?:es|ed|ing)?|pair(?:s|ed|ing)?|holders?|mint|ticker|chart|bond(?:ed|ing)|lp|liquidity|snipers?|bundle[ds]?|rug(?:s|ged)?|bio|tg|telegram|pump(?:fun)?|supply|deploy(?:s|ed|er)?|community|\$\p{L}[\p{L}\p{N}]*)(?![\p{L}\p{N}])`, "iu");
/** A line this short may be a bare "CTO" or "relaunch": nothing else is in it to be news. */
const CTX_BARE_WORDS_MAX = 2;
// A spelling fix: in a line of SPELL_WORDS_MAX words or fewer ("spelt wrong mb"), or beside a ticker, name or ca
// ("Bitcoin dev typo costs a fortune" is news).
const SPELL_RE = any([String.raw`spel(?:t|led|ling)\s+(?:it\s+)?wrong`, String.raw`mis-?spel(?:t|led|ling|ls)?`, "typo", String.raw`wrong\s+spelling`]);
const SPELL_CTX_RE = /(?<![\p{L}\p{N}])(?:ticker|name|symbol|ca|logo)(?![\p{L}\p{N}])/iu;
const SPELL_WORDS_MAX = 5;
// Plumbing only in a short line (SIDE_WEAK_WORDS_MAX words or fewer), and only paired to a quote currency or a ticker
// written as one ("paired to SPY", "paired to $AMC"; "Wine paired with cheese" is no pair). Case-sensitive on purpose.
const WEAK_RE = new RegExp(String.raw`(?<![\p{L}\p{N}])[Pp]air(?:ed|ing)?\s+(?:it\s+)?(?:to|with|under|on|against)\s+(?:[Uu][Ss][Dd](?:[Cc]|[Tt]|1)|[Ss][Oo][Ll]|\$\p{L}[\p{L}\p{N}]*|\p{Lu}{2,}[\p{Lu}\p{N}]*)(?![\p{L}\p{N}])`, "u");
// Where fees go: plumbing when they go to the launch itself (its dev, wallet, holders, a buyback; "Sending fees to his dev
// wallet?", "1% fee to holders") or nowhere said ("Dev claimed fees"), but the story when they go to a person or a cause
// the coin is about ("A token to send all fees to Tommy Robinson before he goes to prison", "every creator fee goes to the
// person you name"). In a line of SIDE_WORDS_MAX words or fewer, as the rest.
const FEE_RE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:(?:send|sends|sent|sending|donat(?:e|es|ed|ing)|giv(?:e|es|ing)|claim(?:s|ed|ing)?)\s+(?:(?:\d+\s?%|all|half)\s+(?:of\s+)?)?(?:the\s+|his\s+|my\s+|our\s+)?(?:creator\s+|dev\s+)?fee(?:s|['’]s)?|\d+\s?%\s+(?:of\s+)?(?:the\s+)?(?:(?:creator|protocol|trading|dev)\s+)?fees?(?:\s+(?:go|goes|going|sent|split))?|fees?\s+(?:go|goes|going|sent|split))(?![\p{L}\p{N}])`, "giu");
const FEE_TO_RE = /^\s*(?:(?:will|are|is|being|all|straight|directly|back)\s+)*(?:to|towards?)\s+((?:\S+\s*){1,4})/iu;
const FEE_PLUMB_RE = /(?<![\p{L}\p{N}])(?:dev|devs|creator|creators|deployer|wallets?|holders?|buybacks?|burn(?:s|ed|ing)?|lp|liquidity|treasury|team|stakers?|me|us|myself|ourselves|marketing|cashback|\$\p{L}[\p{L}\p{N}]*)(?![\p{L}\p{N}])/iu;
/** Whether a fee phrase in `t` is plumbing: it names no recipient, or the launch itself as one. */
function feeSide(t) {
  FEE_RE.lastIndex = 0;
  let m;
  while ((m = FEE_RE.exec(t))) {
    const to = FEE_TO_RE.exec(t.slice(m.index + m[0].length));
    if (to) { if (FEE_PLUMB_RE.test(to[1])) return true; continue; }
    // no recipient: plumbing when fees are moved ("Dev claimed fees") or beside a word of a launch; "BlackRock's 1% fee ETF" is news
    if (/^(?:send|sent|donat|giv|claim)|(?:go|goes|going|sent|split)$/iu.test(m[0]) || COIN_CTX_RE.test(t)) return true;
  }
  return false;
}
const wordCount = (s) => (String(s ?? "").match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu) ?? []).length;

// A disclaimer says what a coin is NOT ("it isn't affiliated with, endorsed by, or connected to the ufc or any fighter",
// "Not financial advice", "for entertainment purposes only"): no lore, whatever its length (up to DISCLAIMER_WORDS_MAX).
const DISCLAIMER_RE = any([
  String.raw`(?:is\s*n['’]?t|is\s+not|are\s*n['’]?t|are\s+not|not|never|in\s+no\s+way)\s+(?:officially\s+|directly\s+|in\s+any\s+way\s+)?(?:affiliated|associated|endorsed|sponsored|connected)\s+(?:with|by|to)`,
  String.raw`no\s+(?:official\s+)?(?:affiliation|association|endorsement|partnership)s?\s+(?:with|to)`,
  String.raw`not\s+(?:a\s+)?(?:financial|investment)\s+advice`,
  String.raw`(?:for|purely\s+for)\s+entertainment(?:\s+purposes(?:\s+only)?|\s+only)`, String.raw`no\s+intrinsic\s+value`,
  String.raw`no\s+expectation\s+of\s+(?:financial\s+)?(?:return|profit)s?`, String.raw`trademarks?\s+(?:belong|belongs|are\s+(?:the\s+)?property)`,
]);
export const DISCLAIMER_WORDS_MAX = 40;
/** Whether `text` is a disclaimer (DISCLAIMER_RE): what the coin is not, never what it is. */
export function disclaimer(text) {
  if (typeof text !== "string") return false;
  let t = text;
  try { t = t.normalize("NFKC"); } catch { /* as written */ }
  const n = wordCount(t);
  // "NFA" / "DYOR" alone are disclaimers; inside a sentence they may be a product's name ("Meet DYOR 1.0.2")
  return n > 0 && ((n <= DISCLAIMER_WORDS_MAX && DISCLAIMER_RE.test(t)) || (n <= 3 && /(?<![\p{L}\p{N}])(?:nfa|dyor)(?![\p{L}\p{N}])/iu.test(t)));
}

/**
 * Whether `text` (one line or sentence, a stranger's or a model's) is only a side fact (the list at the head of the file):
 * SIDE_WORDS_MAX words or fewer with a plumbing phrase (some only beside a word of a coin's launch, a spelling fix only
 * in a very short line or beside a ticker or name), or SIDE_WEAK_WORDS_MAX or fewer with a plain "paired to X".
 * False for anything that is not a string, and for every longer text. Never throws.
 */
export function sideFact(text) {
  if (typeof text !== "string") return false;
  let t = text;
  try { t = t.normalize("NFKC"); } catch { /* as written */ }
  if (disclaimer(t)) return true;
  // a spelling correction of the name ("its Pokémon not Pokemon", "it's spelled X"): about the coin, not its story
  if (/^(?:it['’]?s|it\s+is|its)\s+(?:spelled\s+)?\$?[\p{L}\p{N}.'’-]+\s+not\s+\$?[\p{L}\p{N}.'’-]+\s*[.!]*$/iu.test(t.trim())) return true;
  const n = wordCount(t.replace(/(?:https?:\/\/|pic\.(?:twitter|x)\.com\/)\S*/giu, " "));
  if (n === 0 || n > SIDE_WORDS_MAX) return false;
  const lead = REASON_LEAD_RE.exec(t);
  if (lead && !sideFact(lead[0].replace(/,\s*$/u, ""))) return false; // "After the original token got rugged, ..." stays one
  return STRONG_RE.test(t) || feeSide(t)
    || (MID_RE.test(t) && (n <= MID_WORDS_MAX || COIN_CTX_RE.test(t)))
    || (CASHBACK_RE.test(t) && !CASHBACK_PRODUCT_RE.test(t))
    || (CTX_RE.test(t) && (n <= CTX_BARE_WORDS_MAX || COIN_CTX_RE.test(t)))
    || (SPELL_RE.test(t) && (n <= SPELL_WORDS_MAX || SPELL_CTX_RE.test(t)))
    || (n <= SIDE_WEAK_WORDS_MAX && WEAK_RE.test(t));
}

/** LORE_FALLBACK's modes (lib/config.mjs). */
export const LORE_MODES = Object.freeze(["off", "shadow", "on"]);
/** The header of a coin that tells no story in anything stored (the link it has goes beside it as a chip). */
export const NO_STORY_TOLD = "No story told";
/** The same while its X post is not read yet (not being read now either: "· reading it" stays while it is). */
export const NO_STORY_TOLD_YET = "No story told yet";
/** Recent changed headers kept for health `lore.last`. */
export const LORE_RING = 16;
/** What heads a card after the ladder, in the ladder's order (health `lore.*.rungs`): "model" (a model's line, the post's
 * stored line included), "post", "quoted", "description", "site" (LORE_SITE: the meta description of the site it links),
 * "pair" (LORE_PAIR: its pair's own words, "Priced in $X: “…”"), "narrative" (its rung), "quote" (a quote made before the
 * ladder, kept: a card's post quoted by lib/post-lines.mjs serverLine), "none" (nothing qualified: the honest words). */
export const LORE_RUNGS = Object.freeze(["model", "post", "quoted", "description", "site", "pair", "narrative", "quote", "none"]);

// ---------------------------------------------------------------- LORE_SITE and LORE_PAIR (the lore-headers design 2)
/** A site rung quote has at least this many words (the design: 4 words, 25 characters, checked when it is stored too). */
export const SITE_MIN_WORDS = 4;
// Sales copy (superlatives, calls to act): a site's meta text is written to sell, and "The best memecoin on Solana." passes
// the description rung's checks. A site quote that says one of these is no header (the coin keeps its chip). Tuned from
// the shadow audit; a quote of the coin's own description or post is never checked with it.
const SALES_RE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:the\s+(?:best|greatest|ultimate|hottest|#\s?1|number\s+one|most\s+(?:powerful|advanced|innovative|trusted|popular|profitable))|(?:best|top|#\s?1|hottest)\s+(?:meme\s*coins?|memecoins?|tokens?|coins?|crypto|projects?|gems?)|next\s+(?:big|100x|1000x|bitcoin|solana|pepe|doge)|\d{2,5}\s?x(?:\s+gains?|\s+potential)?(?![\p{L}\p{N}])|to\s+the\s+moon|moon(?:ing|shot)|buy\s+(?:now|today|it\s+now|\$)|join\s+(?:us|now|today|the\s+(?:community|movement|revolution|army|family))|don['’]?t\s+miss|get\s+in\s+(?:early|now)|ape\s+in|financial\s+freedom|life-?changing|guaranteed|massive\s+(?:gains|returns|profits?)|game-?chang(?:er|ing)|world['’]?s\s+(?:first|best|most|greatest))(?![\p{L}\p{N}])`, "iu");
/** Whether `text` reads as sales copy (SALES_RE). False for anything that is not a string. */
export function salesCopy(text) {
  if (typeof text !== "string") return false;
  let t = text;
  try { t = t.normalize("NFKC"); } catch { /* as written */ }
  return SALES_RE.test(t);
}
/** A pair rung quote is cut to about this many characters (the parent's words, inside "Priced in $X: “…”"). */
/** At most this many cards of one list carry one parent's story (LORE_PAIR); the rest say "No story told". */
export const PAIR_CARDS_MAX = 5;
export const PAIR_TEXT_MAX = 100;
/** What a child row on a Trending card headed by its own pair's lore says (LORE_PAIR on). */
export const NO_STORY_OF_ITS_OWN = "No story of its own";
// Quote assets: a coin priced in one of these shares a trading pair, never a story (SOL, stablecoins, wrapped majors,
// $PUMP, HYPE). The pair rung also needs the parent to be a launched coin of the index (lib/coinrows.mjs), which tokenized
// stocks, pre-IPO tokens and bridged coins are not; their names are refused here too.
const PAIR_DENY = new Set(["SOL", "WSOL", "MSOL", "JITOSOL", "USDC", "USDT", "USD1", "USDS", "USDG", "USDE", "PYUSD", "FDUSD", "DAI", "EURC", "WBTC", "BTC", "CBBTC", "ZBTC", "TBTC", "XBTC", "WETH", "ETH", "STETH", "CBETH", "PUMP", "HYPE", "WHYPE"]);
const PAIR_DENY_NAME_RE = /(?<![\p{L}\p{N}])(?:x\s?stocks?|tokeni[sz]ed|pre-?ipo|wrapped|bridged|stablecoin|usd\s?coin|tether)(?![\p{L}\p{N}])/iu;
/** Whether a coin priced in `symbol` / `name` must never get its pair's lore (a quote asset, a stock or pre-IPO token). */
export function pairDenied(symbol, name = "") {
  const s = String(symbol ?? "").trim().replace(/^\$+/, "");
  if (!s) return true;
  if (PAIR_DENY.has(s.toUpperCase())) return true;
  if (/^[A-Z]{1,6}x$/.test(s)) return true; // xStocks: NVDAx, TSLAx, SPYx
  return PAIR_DENY_NAME_RE.test(String(name ?? ""));
}
/** The header of a pair line: `Priced in $X: “words”` (the label inside the string, so it reads right without the small print). */
export const pairHeader = (symbol, words) => `Priced in $${String(symbol).replace(/^\$+/, "")}: “${words}”`;
