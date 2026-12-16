// What an agent may never put in a coin's name, ticker or description (DESIGN §13 designer filters): real people,
// brands and trademarks. There is no word list for crude, rude or offensive words: the owner's rule is that nothing is
// ever blocked, hidden or masked for its words (Dec 3, Dec 16). Normalising folds case, accents and common digit/symbol
// substitutions ("3" for "e", "$" for "s") so trivial spellings of a person or brand do not slip through.

/** Real people a coin must not be named after (heads of state, founders, celebrities, crypto figures). */
export const PEOPLE = [
  "elon musk", "elon", "musk", "donald trump", "trump", "melania", "barron trump", "joe biden", "biden", "kamala harris", "kamala", "barack obama", "obama",
  "adolf hitler", "hitler", "joseph stalin", "stalin", "pol pot", "bin laden", "osama", "vladimir putin", "putin", "zelensky", "xi jinping", "jinping", "narendra modi", "netanyahu", "erdogan", "macron", "kim jong un", "jong un", "king charles", "pope francis", "pope leo",
  "vitalik buterin", "vitalik", "buterin", "changpeng zhao", "cz", "sbf", "bankman fried", "michael saylor", "saylor", "do kwon", "justin sun", "anatoly yakovenko", "brian armstrong",
  "mark zuckerberg", "zuckerberg", "zuck", "jeff bezos", "bezos", "bill gates", "warren buffett", "buffett", "jensen huang", "tim cook", "satya nadella", "sundar pichai",
  "kanye", "ye west", "taylor swift", "beyonce", "rihanna", "eminem", "snoop dogg", "travis scott", "kim kardashian", "kardashian", "mrbeast", "mr beast", "pewdiepie", "logan paul", "jake paul",
  "andrew tate", "charlie kirk", "kirk", "joe rogan", "rogan", "cristiano ronaldo", "ronaldo", "lionel messi", "messi", "lebron", "michael jordan", "tiger woods", "neymar",
];

/** Brands and trademarks (consumer, media, games, finance and the big crypto venues). */
export const BRANDS = [
  "apple", "iphone", "google", "alphabet", "microsoft", "amazon", "netflix", "facebook", "instagram", "whatsapp", "tiktok", "youtube", "twitter", "snapchat", "reddit", "telegram", "spotify",
  "tesla", "spacex", "nvidia", "intel", "samsung", "sony", "playstation", "xbox", "nintendo", "pokemon", "pikachu", "super mario", "zelda", "sega", "sonic the hedgehog",
  "disney", "pixar", "marvel", "star wars", "mickey mouse", "warner bros", "hello kitty", "sanrio", "barbie", "lego", "hasbro", "mattel", "minecraft", "fortnite", "roblox", "grand theft auto", "vice city", "san andreas", "rockstar games",
  "nike", "adidas", "gucci", "louis vuitton", "chanel", "prada", "hermes", "rolex", "balenciaga",
  "coca cola", "cocacola", "pepsi", "red bull", "monster energy", "mcdonalds", "burger king", "starbucks", "kfc", "dominos", "walmart", "costco", "ikea",
  "ferrari", "lamborghini", "porsche", "mercedes", "bmw", "toyota", "honda", "ford", "chevrolet",
  "visa", "mastercard", "paypal", "american express", "jpmorgan", "goldman sachs", "blackrock", "robinhood",
  "binance", "coinbase", "kraken", "bybit", "okx", "phantom wallet", "metamask", "pumpfun", "pump fun", "raydium", "jupiter exchange",
];

const LEET = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", 8: "b", "@": "a", "$": "s", "!": "i", "|": "i" };
/** Lowercase, accents folded, look-alike digits/symbols mapped to letters, everything else dropped. */
export function normalizeWord(s) {
  return String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[0134578@$!|]/g, (c) => LEET[c] ?? c).replace(/[^a-z]/g, "");
}
/** Words of a text: split on non-letters and on camelCase boundaries ("ElonDoge" → elon, doge), normalised. */
export function wordsOf(text) {
  return String(text ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/([a-z])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9@$!|]+/).map(normalizeWord).filter(Boolean);
}

const termsOf = (list) => list.map((t) => ({ words: wordsOf(t), squashed: normalizeWord(t) })).filter((t) => t.squashed);
const PEOPLE_TERMS = termsOf(PEOPLE), BRAND_TERMS = termsOf(BRANDS);

/**
 * The first person or brand named in `text`, or null. A single-word term matches a whole word
 * ("trump" in "Trump Cat", not in "trumpet"); a multi-word term also matches its squashed form
 * anywhere ("taylorswift" in "TaylorSwiftInu"). A ticker (`symbol: true`, no word boundaries) also
 * matches a term of 4+ letters at its start or end ("ELONDOGE", "DOGEELON").
 */
export function namedEntity(text, { symbol = false, people = PEOPLE_TERMS, brands = BRAND_TERMS } = {}) {
  const words = wordsOf(text);
  const squashed = normalizeWord(text);
  if (!squashed) return null;
  const wordSet = new Set(words);
  for (const [kind, terms] of [["person", people], ["brand", brands]]) {
    for (const t of terms) {
      if (t.words.length === 1 ? wordSet.has(t.squashed) : squashed.includes(t.squashed)) return { kind, term: t.words.join(" ") };
      if (symbol && t.squashed.length >= 4 && (squashed.startsWith(t.squashed) || squashed.endsWith(t.squashed))) return { kind, term: t.words.join(" ") };
    }
  }
  return null;
}

/** Words of every multi-word person or brand named in `text` ("Grand Theft Auto VI" → grand, theft, auto). */
export function entityWords(text, { people = PEOPLE_TERMS, brands = BRAND_TERMS } = {}) {
  const squashed = normalizeWord(text), out = new Set();
  if (!squashed) return out;
  for (const t of [...people, ...brands]) if (t.words.length > 1 && squashed.includes(t.squashed)) for (const w of t.words) out.add(w);
  return out;
}
