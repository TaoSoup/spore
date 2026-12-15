# New view on Discover (Trending | New | Both) and reward types

Owner-approved Dec 13 2026 (third sketch). The approved look is the sketch, not this text: where they differ on
looks, the sketch wins. Switches: `NEW_VIEW=on|off` (default off) and `REWARDS=on|off` (default off). With both off
every answer and every byte of work is as before.

## 1. What the reader gets

- A switch in the Discover header: Trending (default) | New | Both. `?view=`, remembered in the browser. Both only from
  1120 px of width (below it the choice falls back to New for that session; the stored choice is kept).
- New: pump.fun coins launched in the last 60 minutes, newest launch first, on the same cards as Trending. Launches with
  the same name (normalised) or the same linked post are one card.
- Min mcap: $2.5k / $4k (default) / $10k. Min holders: Any / 5+ (default) / 12+. Applied in the page, remembered.
- Status line: "13 coins shown of 1,723 launched in the last hour".
- Every coin row, in both lists: 56 px rounded-square logo, reward chip, holders, share of the top 10 (single views
  only), a buyers/sellers bar under the buyers figure.
- Both: two equal columns; title, toolbar, status line, table heading and first card start at the same height; same
  column tracks, same header height (74 px) and row height (72 px). No attention chart in Both.

## 2. Hard limits

- No request to Helius or to `RPC_URL` is added by this feature, ever. `RPC_URL` may be a metered Helius endpoint.
  The reward reads use their own `Rpc` client on `REWARDS_RPC_URL` (default `https://api.mainnet-beta.solana.com`);
  a value whose host contains "helius" is refused at start (the reads stay off, one log line). No fallback.
- Nothing on the event loop for more than ~15 ms at a time: builds run through `lib/sliced.mjs`, reads of many trades
  are paged with yields, PDA searches yield every 16.
- Nothing is blocked or hidden for crude text.
- No label is ever guessed: unknown, unread or failed means no label.
- Others have uncommitted edits in lib/coinrows.mjs, index.mjs, lib/themes.mjs, lib/config.mjs, lib/db.mjs: change only
  what this needs, keep their lines as they are.

## 3. Server

### 3.1 `lib/rewards.mjs`
`rewardOf(mint)` (memory only, sync) → `null` or `{ kind, text, name, pct, title }`:

| kind | when | text |
|---|---|---|
| `holders` | `holderReward` | Holder rewards |
| `creator` | not holder reward, creator is not `feeSharingConfigPda(mint)`, and the curve was re-read after the launch (`refreshedAt > createdAt`); or a config paying the named creator 100 % | Creator rewards |
| `charity` | config pays only DonationFeePda accounts and every config id resolved to one beneficiary of type `charity`, available | Charity (`name` = the charity when there is exactly one) |
| `donation` | as above, but not resolved, opted out, or another type | Donation via donate.gg |
| `github` | one recipient, a SocialFeePda of platform 2 | GitHub account (`name` = login when resolved) |
| `split` | 2+ recipients not all donations | Fee split (`pct` = the donation share when there is one) |
| `other` | one recipient that is neither the creator nor one of the above | Other wallet |

- A coin created before 2026-09-12 00:00 UTC gets a label only when `holderReward` (old cashback coins look the same).
- `title` (tooltip), exactly:
  - holders: "The creator fee is set aside for holders, not the creator. pump.fun sends the payouts and decides who qualifies."
  - creator: "The creator fee goes to the wallet named as this coin's creator."
  - charity: "The creator fee is set to go to donate.gg for this listed charity. The charity may not have agreed, and donate.gg may keep a cut."
  - donation: "The creator fee is set to go to donate.gg. We could not confirm who receives it."
  - github: "The creator fee is set aside for this GitHub account. Its owner may know nothing about this coin, and the fee may never be claimed."
  - split: "The creator fee is divided between several recipients in fixed shares."
  - other: "The creator fee goes to a different wallet from the one named as creator at launch. We can't tell who owns it."
- Decoding: `PUMP_SDK.decodeSharingConfig` (also `adminRevoked`), `decodeDonationFeePda`, `decodeSocialFeePda`, each only
  on an account owned by the pump_fees program with the right discriminator. Verify against the installed SDK.
- Reads: `note(mints)` is called by the list builds for the coins they list and nothing else; a small queue reads configs
  then recipients, 100 accounts a call, at most 10 calls a minute, retried with growing waits. Results in sqlite
  (`coin_rewards`: mint, recipients json, locked, at; `reward_names`: kind+id → name, type, ok, at). A locked config
  (`adminRevoked`) is re-read after 7 days, an open one after 1 h, and only while listed.
- A recipient whose account is not there yet (an escrow made after the launch) is asked again after 1, 2, 4 … minutes.
- Names: `REWARD_NAMES=on|off` (default on with REWARDS=on): `https://api.donate.gg/api/v2/configs/<id>/beneficiaries` (at most 10
  a minute) and `https://api.github.com/user/<id>` (at most 40 an hour), each id once, kept 7 days, a failure retried
  after 1 h (an earlier name stands meanwhile, 14 days at most; a 404 or 410 drops it at once); 8 s timeout, answers capped at 256 KB, no redirects to other hosts, a generic User-Agent, ids validated
  before they go in a URL. Names are outside text: plain strings, control characters removed, cut at 80.
- Holder-reward coins: `creator` is a program account, never a person. `deployer` on such rows and origins is null.

### 3.2 `lib/holder-book.mjs`
Holders counted from the trades Spore stored, for coins launched in the last 24 h that a list shows (or the New build
considers): net tokens per wallet (buys minus sells) → `of(mint)` = `{ n, top10Pct }` or null until loaded. Loaded once in
pages with yields from sqlite, kept current from `recordTrade`/`storeFilled` (no double count: same identity as the
stored row), dropped after 10 minutes unlisted, at most 600 coins. Unknown (null) when the stored trades do not start at
the launch (trimmed or missed) or a wallet's balance is below zero by more than 1 % of supply.

Changed after the review of Dec 13 2026, for the owner to confirm: by the rule above nearly every coin that really has
holders was unknown (tokens sent between wallets), so the default New list was almost empty. A coin whose sums are off by
5 % of supply or less, with at most two wallets below zero for every three holders, now has an approximate count,
`{ n, top10Pct: null, approx: true }`: the holders less one for each wallet below zero, two digits kept ("about 850
holders"). Beyond that it is still null. Limits and the check on chain: the head of `lib/holder-book.mjs`.

### 3.3 Coin rows
`row().tf.sellers`: distinct wallets with a $1+ sale in the window (same pass and same minimum as `buyers`). Every row of /api/stories and /api/new
gains `reward` (REWARDS=on) and `holders` (either switch on); absent otherwise. /v1, /api/trending and wake-up rows unchanged.

### 3.4 `GET /api/new` (lib/new-coins.mjs; 404 with NEW_VIEW=off)
One body for everybody, built at most every 5 s from the same snapshot as the stories (stale-while-revalidate, the same
encoding path as /api/stories):
`{ asOf, tf: "5m", windowS: 3600, floorMcap: 2500, launched, coins, cards }`
- `launched`: every pump.fun launch of the last hour, from memory counts the server already keeps; null when it has none.
- Candidates: tracked coins created in the last hour with mcap >= floorMcap (not `thin` junk), Discover-only ones included.
- A card: `{ key, kind: "new", coins: [row…], line, post, origin, firstAt, lastAt, launch: { name, wallets, coins } | null, buyers5m }`.
  Rows as /api/stories rows (`storyLine`, `deployer`, `parent`, `narrative` where known), most 5-minute buyers first.
  `key` is stable while the card lives (the oldest coin's mint). `launch`: distinct creators and launches of that name in
  the last hour, all launches counted. Cards: newest `lastAt` first; a card keeps its place when one more coin joins it
  (order by the newest coin at the time the card first appeared). **Dec 13, the owner:** the page has the last word, and
  sorts strictly by launch time: cards by their newest coin on screen, a card's rows newest first (discover-new.ts
  `newestFirst`). The server's order counts coins under the reader's minimums, which put cards out of order.
- `line`, by the existing story-line code: the model's line; else the coin's description in quotes; else the linked
  post's words in quotes; else null (the page writes "launched 4m ago by 7xKp…3f"). Never "No story yet".
- `post`: the X post the card's coins link, as a stories card's, in its `unread` form while nothing is stored of it;
  `origin.source` names it either way, so "No post or link" is said only when no coin links one.
- The build asks the tagger nothing new and queues no chain read except `rewards.note`.
- Plain SOL launches the trend gate turned down are not listed. Count them only (shadow): launches still watched with mcap
  >= $4k and 5+ holding wallets, `missed` in health, so the owner can decide later with a number.

### 3.5 Health
`newView: { mode, builds, lastMs, maxSliceMs, cards, coins, launched, missed }`,
`rewards: { mode, rpcCalls, rpcErrors, known by kind, queued, nameCalls, nameErrors, lastError }`, `holderBook: {…}`.

## 4. Page (web/)

- Visual source: the approved sketch. Files: `inner3.js` (markup), `build3.cjs` (CSS), screenshots `s3-both.png`, `s3-new.png`,
  `s3-tr.png`, `s3-ph.png`.
- The one card (`Entry`) and the one row (`CoinRow`) serve every list, the dust included; no second card component.
- Everything the cards do today stays: post one tap away, kind and cue pills, updates, earlier post, also about, wave
  leads, copies, safety chips, the chart (also from "Chart ›" in Both), left/moved states, live prices and flashes,
  blocked coins, held order, keyboard use, `prefers-reduced-motion`, forced colours.
- New: read every 10 s by the same `useHeld`; a new card slides in at the top with a lime left edge and a "new" pill for 60 s;
  while the list is in use or the page is scrolled past its top, new cards wait behind a "Show 2 new" button in the status line. A
  card that falls below the minimums is dimmed ("below $4k") and goes at the next idle read.
- Filters and view choice in one pure module with tests (`web/src/lib/discover-new.ts`).
- The reward chip is a button with a popover (click or tap; Escape or a click elsewhere closes it), neutral colours.
- An older server (no `reward`, `holders`, `sellers`; 404 on /api/new): Trending as before, New says
  "New coins are not switched on yet." No errors in the console.
- Both reads both lists; a hidden list is not read.

## 6. Added after going live (Dec 13 2026, the owner comparing with other terminals)
- **Launches not shown.** A card ends with "+N more launches not shown", which opens them in place: its own coins under the
  reader's minimums as whole dimmed rows, then the launches of its name the server does not list (`copies`, `copiesN`) as
  one quiet line each. Beside it, why the coin on the card is the one shown ("Shown: most buyers"), only when every row bears it out.
  The line and its rows are held with the list: in use, nothing appears, goes or moves.
- **Faster.** A launch crossing one of the page's market cap minimums builds the list at once (at most every 2 s, only
  while someone reads it) and sends SSE `newcoins`; the page reads the list then. The 10 s poll stays for the numbers.
  No chain read and no request of any kind is added.

## 7. Headers at once (Dec 13 2026, the owner: "we should be able to very quickly see what it's about")
Design by Fable. This replaces the order of `line` in 3.4 and "the build asks the tagger nothing new".
- **At once**, from what is stored: the description's telling words in quote marks, else what the coin has (a row's `has`,
  `{ k, text }`: "links a TikTok video", "links an X post · reading it", "no description, post or link"). Read from the links' addresses only.
- **When its post is read**: the sentence of it that names the coin, else the first that says something (lib/post-lines.mjs
  tellingQuote, every refusal of quoteText kept). It takes the place of the description's words.
- **When the model answers**: its line, unless it is thin (coin-lines.mjs thinLine); then the quote stays.
- A launch's post is asked for when a trade takes it to $4,000, the page open or not (xposts.mjs `low: "new"`: before the low asks,
  after the full ones, 8 in line, `XPOST_NEW_DAILY` 1,000 a UTC day inside `XPOST_DAILY`, none of the day's last 300). Keyless; no chain read.
  A coin let in early (`TREND_EARLY`) is asked for as well since Dec 14 2026: before, its header said "not read yet" until it passed,
  for most of them for good (measured: about 12 more posts an hour). The tagger still waits for the pass.
- While the list is read, a post, a model's line or a coin's details arriving for a listed coin builds and announces it (`newcoins`).
- The tagger waits up to 8 s for a post about to be read, so a coin is read once, with it. A coin answered without its post, with no
  line or one that says nothing its name does not, is read again for its line when the post comes. Coins at $4,000+ are offered as page coins.
- While the list is in use a header that says something never goes back to a fact. On a phone a New header is always two lines high.
- Health: `newView.headers` (what the last list's coins were headed by), `postAsked`, `postRefused`, `nudgesText`; the posts' `newUsed`.

**Details that fail to load (Dec 13).** A listed launch, or one at $4k or more, whose metadata file could not be read is tried again 5, 10, 20, 40, 80, 160 and 300 s after each failure (lib/meta.mjs `hurry`), two such files at once at most, and then on the usual backoff. The quick tries are not counted in the stored row. While they run the card says "reading its details", after them "its details could not be read". Health: `meta.run.quick` (tries) and `quickFetched`.

## 8. The OG and other older coins of a name (Dec 13 2026, `OG_TAG=on`)
The owner: a token is often launched again a day or more later, and people then buy the OG, which is not always the first one
launched. Sketch A (its own row) chosen by the owner; design by Fable.
- **The row.** Under the new coin, at most two slim lines: tag, ticker, age, market cap, 24 h volume, "View". The whole line opens the
  coin's page; there is no Buy on it, so the one on the card is always the new coin's. The new coin gets a "new" tag beside them.
- **OG**: the same name (twinPart; the ticker alone is noise), launched an hour or more before the card's first coin of it, the most 24 h
  volume, a trade in the last 30 min, a $20K+ market cap and $25K+ in 24 h (once tagged: 60 % of both).
- **Older**: two whose volumes are near each other (the second at half the first's or more): neither is called the OG.
- **Also trading**: over an hour old, a trade in the last 30 min, $5K+ in 24 h.
- A tag moves only when the change held for 15 minutes, at once when the tagged coin stops qualifying. A row once shown stays, dimmed
  and "quiet" when it stops trading, unless two that do trade need the places. With the list in use no row and no line comes, goes or moves.
- **The rest** is counted: "40 older, quiet", or "7 more older" while some of them trade. A coin whose launch was not seen is aged from its
  first stored trade ("12d+") and is not in the count.
- A card of several names (joined by one post) shows only older coins named like a coin it draws, and no count.
- Spore does not know every coin: a card with none says nothing, never that there is none.
- Cost: names of the coins traded in 24 h (about 13,000 names) every 30 s; a count over all 860,000 names, 0.25 s of CPU in slices, at most once a
  minute, each name again after 30 min. No request of any kind.
- On Dec 13's list (66 cards): 17 had a row, 6 an OG.

## Speed (Dec 13 2026)

New launches came late for three reasons, measured on the live stream (12 minutes, over $4K -> on the page):

1. The trend gate's hourly limit was full, so launches that had passed waited for a free place (18-25 s, some for minutes).
   Now `TREND_GATE_PER_HOUR` is set above the usual number of passes and `TREND_GATE_PER_MIN` guards the event loop.
2. Twelve counted buyers come after $4K. `TREND_EARLY` lets a launch in at $4K with 5 late buyers, provisional: New shows it,
   everything else (`inTrending`, lib/trend-gate.mjs) leaves it out until the full pass. `trend_gate` outcome `early`, then
   `promoted`. Code from before this change would load `early` rows as ordinary tracked coins: switch the setting off to go
   back, not the code.
3. The event loop was held 0.5-1.4 s at a time: the trim of a busy coin's trades inside a live insert (now `trimStep`, a few
   rows at a time), the refresh stamps in one commit (now 50 rows a commit), and the metadata coverage of every
   `/api/health` read (now counted by the minute's sweep).

Result: median 5.2 -> 1.4 s, 75th percentile 36 -> 3.4 s, 90th 42 -> 9.1 s; requests over 250 ms 6 % -> 0.7 %. The "before"
run had 9 listed coins, the "after" run 58. Left out on purpose: the `processed` stream (saves 0.2 s) and rows inside the
SSE event. Not built: a clean-up of coins let in early that never pass (about 3,500 a day).

## 9. Same-name coins grouped on one card (Dec 14 2026, `GROUP_ROWS=on`)
The owner: "just the new pair, OG / Also trading, then show all", with icons and few words. Design by Fable (sketch 6). The server works
out everything that needs a judgement; the page compares rows with the lead it draws and writes the words. Only `group` is added to a card (README, `card.group`), so
switching it off is the way back and an older page is untouched.
- **Broad volume** is the measure: 24 h volume without the three biggest wallets. Plain volume named a coin three wallets traded with each other ($698K, 3 buyers).
- **Lead**: the newest launch of the hour with real buying ($4K+, 12+ buyers, at most half its volume from 3 wallets), else the one most wallets
  bought. Launches the page lists by default ($4K, 5 holders, or not counted) come before the others: the second row and its tag are worked out beside the first lead, so that
  one should be the coin the page draws (Magic Computer Swarm: $4.06K and no buyer leads, the $3.73K one with 256 buyers is second).
- **Second row**: the most broad volume among the others of that name that trade now, any age; under the page's minimums too. `OG`: over an hour old, $25K+
  broad, twice every other coin of the group, the lead included. `Most traded`: the most broad volume of the group. `Also trading`: the rest.
- **A launch Spore did not see** belongs by its first stored trade, under an hour ago too ("22m+"): it may be second, never lead, never be the OG in its first hour. That time is
  `firstSeenOf` (lib/coinrows.mjs): one read of the index on (mint, time) per coin, remembered while the server runs.
- **Holding still**: a new lead 20 s, the old one kept down to $2.4K and up to 60 %; another second row 3 min, at once when the shown one stopped trading;
  a coin gains OG after 15 min, `Most traded` after 3, OG kept down to $15K and 1.2 times. Remembered 30 min per card, gone with a restart. **A tag is lost at once** when the
  figures no longer bear it or are not known any more: held, the row said "Most traded" beside a new coin with more volume.
- **"Quiet now"** is said from `live` alone (no trade for 30 min). `trading` also asks for volume beyond three wallets, so a coin three wallets trade right now has it false.
- **"Most volume $X"** in the footer is said only of a coin with more than both coins on the card; `top` itself is measured against the second row, which is what the page needs when
  the reader's minimums put another coin first.
- **"Show all" while the page shows others**: the list stands still in use, so the page may draw a lead and a second row the server has moved on from. The route sends its own two as
  `also`; the page puts them in their place and leaves out the two it draws.
- **Wallets**: of coins under an hour old from the held trades, one stepped pass a build; a coin whose held trades miss a tenth of its volume counts as an older
  one. Of older ones by a worker thread (lib/wallet-spread.mjs): per card the 4 with the most volume of the lead's name at $5K+, 6 more for an opened card, kept 5 min. A build waits up to 1.5 s for ones it
  never asked for before. An answer over 20 min old (the worker does not answer) is not used. Not counted: never OG, `most` or real buying.
- **The volume of a young coin** is the larger of lib/activity.mjs' and the held trades': what the trend gate kept of a launch before it passed is only in the second.
- **`says`**: GitHub: "github" within three words of fee(s); charity: a word of its name (4+ letters, or the first 5+ of one) within three of fee(s), donate, charity,
  proceeds. One sentence, its own stored post only, and nothing when a "no" or "not" stands before it.
- **Fees**: the reward reader is told of the second row's coin (its own free endpoint and cap). Opened rows show what is stored (`rewards.peek`), never ask.
- Cost on a made-up load (60 cards of 63 coins, 250,000 held trades, an older coin with 60,000 trades in 24 h): about 60 ms of CPU a build in slices, the
  longest step 4 ms; the worker needs 0.1 s for the busy coin, 6 ms for one with 3,000 trades. About 1 KB a card with three coins, uncompressed.
- Left out: "first launch of this name" (`first`): an undated coin of the name may be older, so it would not be sure.

### 9.1 Same ticker, another name (Dec 15 2026, `SAME_TICKER=on`, needs `GROUP_ROWS`)
The owner approved coins with **another name but the lead's ticker** on a card when rule D links them ("Skydive" and "OpenAI Skydive",
both $SKY). The ticker alone is noise ($FUD: 120 older coins of 27 names), so D asks for more. Built in lib/same-ticker.mjs (the rule and
its counts) and lib/group-rows.mjs (the rows); the page in web/src/lib/discover-group.ts and components/DiscoverGroup.tsx.
- **Rule D**, as tested (`m` a candidate, `c` the card):
  `m.tick && ((m.post && m.postFan <= 20) || (m.img && m.imgFan <= 5) || (m.creator && m.creatorLaunches <= 10) || (c.tickLen >= 3 && m.ageH <= 72 && (((m.post || m.img || m.creator) && (m.pair || c.old24 <= 30)) || (m.pair && c.old24 <= 10) || (m.pair && m.ageH <= 1 && (c.old24 <= 30 || c.old24names <= 5 || (c.old24 <= 100 && c.old24names <= 10))) || (m.tickIsLeadName && m.usd >= 50000 && m.ageH <= 24 && m.pair && c.old24names <= 5))))`.
  `matchD(m, c)` returns its clauses that hold as `reasons`, in this order: `post`, `picture`, `launcher` (the first three clauses and
  the shared-link part of the fourth), `rare` (same pair, 10 or fewer older coins of the ticker), `hour` (same pair, launched within the
  hour), `name` (the ticker is the card's name). Some reason holds exactly when D does: checked against the backtest's expression over all
  13,683 candidates of its 19,675 cards, 0 differences, 1,820 matches.
- **Fields.** fold = NFKC, lower case, letters, marks and digits (twinPart). L = the card's lead. `tick`: the folded tickers are equal
  and not empty; the folded name differs from the card's names (those are the same-name path). `pair`: the same quote (SOL when none).
  `post`: the same X status id (twitter link, else website); `postFan`: coins linking it. `img`: the same picture, IPFS CID-folded (else the
  URL without query); `imgFan`: coins using it. `creator`: the same launcher (else curve creator); `creatorLaunches`: its launches in the
  day up to the card's first launch. `ageH`: hours from the candidate's launch (else its first stored trade, only when already read) to
  the card's first launch; unknown: no age-bound clause holds. `tickLen`: the lead's folded ticker length. `old24` / `old24names`: coins of
  the ticker launched over 24 h before L (an unknown launch counts as old) and their names; kept exact up to 100 and 10, which is all D asks.
  `usd`: 24 h volume. A candidate must trade as 9 defines it (or did $5,000 in 24 h, for "Show all").
- **Fill-only.** A card with any trading coin of the lead's name keeps its second row exactly as before; the linked coins are then in
  "Show all" only. Without one, the second row may be the linked coin with the most broad volume (the same hold and wait as 9), tag
  `tick` ("Same ticker"; never OG), `most` ("Same ticker · most traded") with more broad volume than the lead and every other coin of the card
  (held like "most": 3 min to gain, lost at once). When the reader's minimums put another coin first, the page drops the same-ticker
  row and section (they were matched against the server's first coin); a trading first coin of the name may take the row as in 9.
- **Page** (owner-approved sketch): teal tag, the coin's full name, a link icon and the first reason in words (+N more), "priced in X" when
  the pair differs; the title says "Different name, same ticker $SYM. Linked because it …. Spore does not know if the two are about the same
  thing." "Show all N" counts them; they follow the name's coins under "Same ticker, other names · N", at most 10.
- **Counts, from memory only.** A traded-ticker index (24 h volume) at most once a minute; one sliced pass over every coin held for the tickers,
  posts and pictures the leads ask for, at most once a minute, a ticker again after 30 min, a post or picture after 2 min (copies come fast);
  a wallet's launches from model.creators, kept 10 min. About 0.9 s of CPU a pass on 860,000 coins (synthetic), in 8 ms slices. Wallet spreads
  of linked coins through the SpreadBook within the card's 4 (only when they can be second) and the 6 of an opened card. No request of any
  kind, no DB query: the reward reader is not told of a linked row (its fee may read "not read"), a launch not seen is dated only when its first
  trade was read before. A fault drops only these fields (health `newView.groups.ticks`). A card waits one list for its first counts.
- **Backtest** (8 days, Dec 7-15 2026, 19,675 cards, blind-judged): fill-only 91 cards a day, 91% good, 1.2% wrong; on held-back tickers 0 wrong of 135.
- **Known gaps.** The backtest counted `postFan` / `imgFan` over 8 days of coins; memory holds every coin (but idle untracked ones), so fans
  can be larger and D a little stricter. A post or picture count can be up to 2 min old, so a fast-copied post can pass with a fan a
  little low. Only coins traded in the last 24 h are candidates, and at most 200 a ticker on a card. A coin with the lead's ticker and the
  name of another coin of the card (a card grouped by post) is not a candidate: it stands in "Show all" as a coin of that name. A card lives an
  hour, so a coin can launch up to an hour after the card's first coin; the backtest only saw ones up to 15 min after, so a
  candidate launched later than that is left out (LATE_S). A launch not seen whose first trade was never read
  has no age. The linked coins are not part of `n`, `hourN`, `olderN`, `top` or "pairs differ". Spore does not know every coin on Solana.
