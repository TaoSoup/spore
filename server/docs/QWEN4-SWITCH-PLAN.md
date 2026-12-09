# Switching the live local model from Gemma 4 12B to Qwen4-35B-A3B

Written Dec 8 by Opus (a one-off exception to "Fable plans": the owner asked for it while Fable was out of credits).
Built on [QWEN4-SWITCH-AUDIT.md](QWEN4-SWITCH-AUDIT.md) (code audit with file:line evidence) and the measurements in
[LOCAL-OPENAI-RUNTIME.md](LOCAL-OPENAI-RUNTIME.md). Nothing here has been done yet; every live step waits for the owner.

## Where things stand

- Live: `NARRATIVE_LOCAL=fallback`, Gemma (`gemma4:12b`, Ollama on 127.0.0.1:11435). Claude has refused the account
  (billing) since the pause, so the route is in a local spell: **Gemma does all the tagger's reads** (health
  `narrTags.local.routing = "local"`; 3,334 requests, 176 failed, last error `too_large`, p50 1.3 s a request).
  Every 10 min one request tries Claude again; an answer would switch back to Claude.
- The same LocalRoute serves the tagger (first, careful with pictures, second/quorum reads), post lines
  (`POST_LINES_LOCAL=on`), story headers (`STORY_HEADERS_LOCAL=on`), the topics re-ask (`TOPIC_TAGS=on`) and the
  theme Pick/Pair questions (`WAVE_THEMES=shadow`, coinrows askLocal). **They all move to Qwen4 together**; the GPU
  (12 GB) cannot hold Gemma and Qwen4 at once, so there is no side-by-side mode.
- Qwen4 is measured only on the tagger's coin reads, text only: ~0.83 s/coin (Gemma 0.75) and about 75-80% agreement
  with Claude careful reads (Gemma 56-73%). Its client (`lib/local-openai.mjs`) is on the local branch
  `local-openai-runtime` (worktree spore-qwen4) and is not wired into the server.

## Owner decisions (needed before stage 3)

1. **Pictures.** Qwen4 runs without its vision part. Either (a) `NARRATIVE_IMAGES=off` at the switch (careful reads
   lose the picture, which Gemma reads today), or (b) download `mmproj-F16.gguf` (0.9 GB, huggingface.co/unsloth/
   Qwen4-35B-A3B-GGUF; C: has ~39 GB free) and test VRAM and picture reads first (stage 2). Recommended: (b), and
   fall back to (a) if it does not fit in VRAM or reads worse.
2. **Go/no-go on the other text jobs** after their stage-2 results (post lines, headers, topics, themes). If one is
   worse than Gemma, its `*_LOCAL` setting can go off (then it waits for Claude, which is refusing today: those texts
   stop being written until credits return).
3. **Trial length, rollback triggers and mode** (proposed in stage 5: 24 h, roll back on any trigger listed there;
   keep `NARRATIVE_LOCAL=fallback`, so Claude takes over again if credits return, or run the trial with `on`).
4. **Merging into main and committing** (stage 3): the live checkout has another session's uncommitted WAVE_THEMES
   work; the Qwen4 commits go in without touching those files.
5. **Each live step** (stopping Ollama, starting llama-server for good, editing server.env, restarting the server).

## Stage 1 - code (Opus, on the branch; ~4-5 h; nothing live)

1. **Runtime setting.** `NARRATIVE_LOCAL_API=ollama|openai` (default `ollama`, so nothing changes until set) in
   lib/config.mjs; narrtags builds `openaiClientFactory` for `openai`, `ollamaClientFactory` otherwise. Fix the model
   name error text ("Ollama model name" -> "local model name"). Tests: config accepts/refuses; the factory chosen.
2. **Tuning only for tagger coin reads.** `exactCoins` (today applied to every request), `lean`, `compact`,
   `trim: "fields"` and `sameNew` change a reply schema's keys and shape. Today `compact` would also rename the keys of
   post lines, headers and topics schemas, and `exactCoins`/`trim` act on the topics-only schema (it has `coins[].n`).
   Apply all five only when the ORIGINAL schema (checked before exactCoins) is the tagger's: `coins[].items.properties
   .kind.enum` is exactly existing/new/none (true for REPLY_SCHEMA and its refs/batch/kind/topics variants; the nested
   refs[].kind enum does not match). Every other request goes out with its plain schema. `ids` stays off (it forced
   wrong filings). Setting: `NARRATIVE_LOCAL_TUNE=on|off` (default on with `openai`). Tests: post-lines, header,
   topics-only and themes requests leave toOpenAI with their schema unchanged; a tagger request with topics/refs/kind
   fields is tuned and its reply reads back (short keys `tp`, `rf`, `nk`, `a`; trim on entries carrying topics).
3. **Pictures without vision: the engine must know, not the client.** Dropping image parts inside the client would
   store a text-only read as a picture read (hadImg=1, so it is never asked again with the picture; checkCoinLine's
   picture leniency; the no_text guard skipped; the pictures system text still sent; images.sent counted; #picAsk
   re-asks wasted). Instead: LocalRoute exposes `vision()` ("yes", "no" or "unknown"), read from llama-server
   `GET /props` (`modalities.vision`) on a 5-min TTL, never caching a failed read; a missing field or a 404 is
   "unknown". TagEngine builds the request with `pictures: false` whenever `routesLocal() && vision() === "no"`, so the
   text variant, hadImg, the line checks, images.sent and #picAsk all follow. "unknown" sends pictures as today (the
   existing picture_refused path handles a 400). Health: `narrTags.local.vision`. Tests: a no-vision answer is stored
   hadImg=false and its line checked as text-only; a TTL re-read after the server gains vision; a failed /props is not
   cached.
4. **Context margin.** toOpenAI adds notes (short-key legend, trim and same-new notes; ~150 tokens) after
   LocalRoute's size check. Start llama-server with `-c 16896` while `NARRATIVE_LOCAL_CTX` stays 16384, so the notes
   always fit (KV cost of 512 more tokens is small: check VRAM in stage 2). Test: a request at the limit fits.
5. **Probe tools on the openai API and live-shaped requests.** `scripts/local-text-probe.mjs` (post lines + headers)
   gets `--api openai` like the coin probe; the coin probe gets flags for the live request options (topics on, and
   refs/kind as live has them), since live first/careful/second reads ask for per-coin topics and the Dec 8 numbers did
   not; a small topics replay and a themes Pick/Pair replay (read-only, from stored requests or rebuilt from the DB) for
   both runtimes; a load replay that fires the live mix at once (below).
6. **Health and a trial log.** `narrTags.local` gains `api`, `vision` and `p95Ms` (from the same last-200 times as
   p50Ms), and `timeout` stays its own lastError class. A read-only script `scripts/health-log.mjs` appends a health
   snapshot (local, images, quorum, post lines, headers, pending/dropped) to a file every 10 min, so per-hour rates can
   be computed (all counters reset when the server restarts). README/doc lines for the new settings.
7. **One pinned llama-server command.** A script in C:\models\qwen4 (e.g. `serve-live.sh`) holding the full final
   command, so a restart can never drift: start.sh base flags plus `-c 16896 -np 1 --n-cpu-moe 25 --spec-type
   draft-mtp --spec-draft-n-max 3` (+ `--mmproj C:/models/qwen4/mmproj-F16.gguf` if decision 1b). Without `-np 1`
   recent builds pick several slots and split or share the context.

Review: one independent code review of the diff, then the owner decides on committing (stage 3).

## Stage 2 - test everything Qwen4 would do (~3-4 h in short windows; Gemma stopped meanwhile, owner OK each time)

Run on a quiet GPU (no game or browser video: shared VRAM slowed Qwen4 2-10x on Dec 8). Ollama is stopped (the process
killed, not just unloaded: a running Ollama reloads Gemma on the server's next request, beside Qwen4). **While it is
stopped, all tagging, post lines and headers stop** (Claude refuses too): coins wait in the queues and some can be
given up. So stage 2 runs in short windows the owner accepts (e.g. 45-60 min each); before and after each window note
health narrTags pending and dropped, and after Ollama is back confirm local `ok` is rising within ~15 min. Each test
also runs on Gemma for the baseline (existing Gemma baselines are reused).

First, by hand on the pinned command: `curl :8090/props` (confirm `modalities.vision`,
`default_generation_settings.n_ctx` = 16896, `total_slots` = 1), and send one image request to a server without the
mmproj to see the real status code (400 or 5xx).

| Job | Tool | Pass mark |
|---|---|---|
| Coin reads, live-shaped (topics on, refs/kind as live, tune on) | local-model-probe, ref3 | 0 unparsable (topics too); agreement within noise of 75-80%; unanswered <= 2%; s/coin noted (Dec 8 runs had no topics: not "done" until this passes) |
| Careful reads with pictures (if decision 1b) | local-model-probe with `--img-dir` | as above, and no worse than Qwen text-only careful |
| Post lines | local-text-probe `--api openai` | check pass rate and kept lines >= Gemma's; 0 unparsable |
| Story headers | local-text-probe `--api openai` | check pass rate >= Gemma's; 0 unparsable |
| Topics re-ask | topics replay | 0 unparsable; topics agree with Gemma's on >= ~80% (spot check the rest by hand) |
| Themes Pick/Pair | themes replay | 0 unparsable; same picks as Gemma on >= ~80%, by-hand look at the rest |
| Load, the live mix at once | load replay: a 20-coin first read, 3 second reads, a 5-coin careful read (pictures if 1b), a post-lines batch of 6, a header and a themes ask | the slowest request well under the 120 s timeout (pass < 60 s; the timeout counts queue time, and a timeout pauses the engine with backoff from 30 s up to 15 min) |

The text probe's judge pairs need Claude; while the account refuses, compare check pass rates and read a sample by
hand (it is the owner's call whether to spend Claude credit on judging when they return).

VRAM check with the final flags (`-c 16896`, MTP 3, mmproj if chosen): `nvidia-smi` must show room (target <= 11.6 GB).
If the mmproj does not fit, raise `--n-cpu-moe` by 1-2 and re-measure s/coin, or take decision 1a.

### Stage 2 results (Dec 8, one window 05:50-06:16 UTC; text only, pictures not tested)

The window: Ollama was stopped at 05:50 and Qwen4 started with serve-live.sh. It was stopped at 06:15 and Ollama restarted
at 06:16 (tab "Gemma Ollama :11435"). Live coin reads paused for ~26 min, then the backlog (159 pending) drained in ~5 min,
with 0 dropped. Gemma baselines were run on the live Ollama just before the window. Every comparison below uses
identical inputs on both models.

- **Server by hand:** /props said vision false, n_ctx 16896, total_slots 1. An image request without the mmproj gets
  **HTTP 500** ("image input is not supported"), so the vision gate is needed. VRAM peaked at 11.68 GB (target 11.6;
  desktop apps held 1.7 GB). MTP draft acceptance was 0.65.
- **Live-shaped coin reads (ref3, topics + refs + kind; 73 fair coins of 150, because the live shape offers the
  narratives as of the window start):**

  | | Gemma | Qwen4 (tune on) |
  |---|---|---|
  | Quick read | 57.1 % | 65.3 % |
  | Plain read | 69.4 % | 69.9 % |
  | Careful read | 71.8 % | 65.8 % |
  | Coins unanswered | 21 | 1 |
  | Unparsable replies | 0 | 0 |
  | s/coin | 1.99 (sharing Ollama with live traffic) | **2.23** |

  Every coin had topics and refs in both runs. Noise at 73 coins is about ±11 points. **The live shape more than doubles
  the reply per coin** (Qwen 43 to 97 tokens, Gemma 65 to 128) and adds 60 % input. Qwen's s/coin went from 0.82 to 2.23,
  so on the real work it is no faster than Gemma.
- **Post lines (60): fail.** Kept: Gemma 55, Qwen 43 (14 rejected, 3 thin). The attribution check refused Qwen 38 times
  against Gemma's 20. Qwen is faster: median 1.9 s against 3.2 s a request.
- **Story headers (10): pass.** Both wrote 9 of 10. Qwen is faster: median 1.6 s against 2.7 s.
- **Topics re-ask (the same 36 coins): pass with a caveat.**
  - Against the stored live tags, Qwen shares a tag on 16/22 and Gemma on 15/22. Qwen against Gemma: 25/35.
  - Qwen left 1 coin empty, Gemma 6.
  - Caveat: Qwen falls back to the generic "meme" / "memecoin" where Gemma gives a specific word (LIBRA, Opium Bird,
    Muse Charm). That needs a rule line before a switch.
  - Under load one Qwen topics reply hit max_tokens (cut, so malformed in live).
- **Theme Pick (36 tags, identical rebuilt lists): a different trade-off, no pass.**
  - Same set as the live verdict: Qwen 13/36, Gemma 9/36. Recall of the live picks: Qwen 0.33, Gemma 0.64. Picks: Qwen 37,
    Gemma 61.
  - By hand, Qwen refuses loose links Gemma makes (virus/viral, reddit/4chan, prediction/conjecture), but also misses
    real ones (Palantir/Alex Karp, Take-Two/GTA 6, grinch/christmas). The 80 % mark is not reachable: Gemma repeats
    itself on only 9/36 rebuilt questions.
- **Theme Pair (36 bridges): fail.**
  - Agrees with the live verdict: Qwen 26/36, Gemma 31/36. Yes answers: Qwen 21, Gemma 34, live 31.
  - Qwen says no to clear same-story pairs (Collector Crypt/pokemon, Zcash/sapling, 4chan/biz, $WASTED/Take-Two).
  - The replay has no coin story lines (they are not logged), so this may understate Qwen.
- **Load (all at once: a 16-coin read, two 3-coin, two 6-coin, 2 topics, 1 Pick, 1 Pair): fail.**
  - The slowest took 104 s (pass < 60 s, timeout 120 s). With one slot the requests queue, and the coin reads alone add
    up to ~100 s. Gemma's load was not measured.

**Verdict:** do not switch as it stands. Qwen answers more coins and reads quick reads better. But on live-shaped work it is
no faster than Gemma, it keeps fewer post lines, and it is too cautious on Pair; load also fails. What could change that:

1. Prompt lines for Qwen: no generic "meme" / "memecoin" topic, and the post-line attribution rule. Then re-run post
   lines and topics.
2. A Pair replay with story lines.
3. Cut the live-shape reply: shorter refs or topics keys under tune.
4. A second window to re-measure.

### Stage 2, window 2 (Dec 8, 06:41-06:59 UTC; after the prompt fixes in 047bc4c)

Fixes tried: the topics note (no "meme" / "memecoin" / "crypto" / "token" / "coin"), the post-lines voice-word note,
more room for topics-only replies, and leaner none entries (parody_of, refs, about, nk optional). Same inputs as
window 1 (topics `--same-as`, Pair from the cut theme log, with coin story lines this time). Ollama was stopped
06:41-06:59; it was restarted in tab "Gemma Ollama :11435" (c184). VRAM peaked at 11.62 GB, MTP acceptance 0.71.

| Job | Gemma | Qwen4 window 1 | Qwen4 window 2 |
|---|---|---|---|
| Coin reads: quick / plain / careful | 57.1 / 69.4 / 71.8 % | 65.3 / 69.9 / 65.8 % | 65.8 / 67.1 / 65.8 % |
| Coins unanswered | 21 | 1 | **0** |
| s/coin (live shape) | 1.99 | 2.23 | **1.70** (51 tok/s; partly a quieter GPU) |
| Post lines kept (60) | 55 | 43 | 46 (attribution refusals 38 -> 26; Gemma 20) |
| Story headers | 9/10 | 9/10 | 8/9 (one fewer in the sample) |
| Topics: shares a stored tag | 16/23 | 15/22 | **17/23** |
| Topics: generic tag (meme etc.) | 3 | 25 | **0** |
| Pair: agrees with live (36) | 30 with lines, 31 without | 26 | 26 (yes 29, was 21; live 31) |
| Load: slowest request | not measured | 104 s | 67 s (pass < 60 s) |

- **Fixed:** topics (no generic tags, best match of the three) and speed (now faster than Gemma per coin).
- **Better, still short:** post lines (46 vs 55); load (67 s vs the 60 s mark, 0 failed).
- **Still failing:** Pair. With story lines Qwen says yes more often, but it still disagrees with Gemma on 6 of 36
  (all Gemma yes / Qwen no: twitter/x, $WASTED/Take-Two, Dogecoin/ginchan, pikku/trading cards, SpaceX/tiktok,
  4chan/bull) and with live on 10.
- Coin-read agreement is within noise of window 1 and of Gemma.

**Verdict after window 2:** closer, still do not switch. Left: Pair caution (a Qwen-only Pair note, or keep Pair on
Gemma/Claude), post-line attribution (9 more refusals than Gemma), and load just over 60 s.

### Stage 2, window 3 (Dec 8, 07:21-07:32 UTC; Pair only)

Window 2 scored Pair against the live verdict, which is Gemma's own answer, and Gemma says yes to almost everything
(153 of 159 when asked again). So all 150 distinct Pair questions of the cut theme log (with the coins' story lines)
were labelled by three blind judges: 117 same, 123 of 150 unanimous, judges agreeing 85-91 % pairwise. The first 36
were the dev set (notes written from them); the other 114 were held out. Qwen ran with no note, note A (one tag being
another name for the other counts) and note B (A plus "priced in the same coin is never a link").

| Against the judges | Dev (36) | Held-out (114) | Held-out, unanimous only (95) |
|---|---|---|---|
| Gemma, live verdict | 29 | 93 (82 %; wrong yes 13, wrong no 8) | 80 |
| Gemma, asked again | 27 | 96 (84 %; wrong yes 18, wrong no 0) | 80 |
| Qwen, no note | 29 | 91 (80 %; wrong yes 4, wrong no 19) | 82 |
| Qwen, note A | 28 | 92 (81 %) | 84 |
| Qwen, note B | 28 | 85 (75 %; wrong no 28) | 78 |

- **Pair is near parity, not a fail.** Qwen is right more often on the clear pairs, Gemma on the split ones (it says
  yes, and the judges' majority mostly said yes).
- Qwen's wrong "no"s: a place or detail tag drawn from the same coins' story (a hippo and its country, a bull coin and
  its family), and a company and its other names. Gemma's wrong "yes"s: links through the priced-in coin.
- **No note is sent** (PAIR_NOTE empty): A is within noise, B is worse. `--pair-note` stays for probes.
- Speed: median 1.3 s a question, slowest 4.0 s.
- After the window the live tagger again held off for a few minutes (backoff from the network errors), nothing dropped.

**Verdict after window 3:** Pair no longer blocks. Left before a switch: post lines (46 kept vs Gemma 55) and the load
mark (67 s vs 60 s); owner decides whether a wrong "no" on Pair (two story cards where one would do) is acceptable.

### Stage 2, window 4 (Dec 8, 09:20-09:26 UTC; post lines only)

Fix tried: the voice grammar (lib/local-openai.mjs voiceSchema, VOICE_CLAIM / VOICE_PITCH, Qwen only under tune):
`kind` before `happened`, and a claim's or a pitch's `happened` must open with a voice from a closed list ("Poster
says", "Claimed", "Reportedly", "Argues", "Could", "Run a ..."). On 1,985 stored lines no line the grammar allows fails
hasVoice; it covers 91 % of good stored claims and 94 % of pitches. The same 60 posts as Gemma and window 2
(`--items`); grammar on and off in the same window. The first grammar also allowed "up to four words, then a voice
verb": its preflight trapped Qwen ("Features a detail " then one unspaced word until max_tokens), so that branch was
dropped before the run. Ollama was stopped 09:20-09:26 and restarted in a new tab, "Gemma Ollama :11435" (c186).

| Post lines (60) | Gemma | Qwen, grammar off | **Qwen, grammar on** |
|---|---|---|---|
| Kept | 55 | 46 (window 2: 46) | **51** (thin 9) |
| Attribution refusals (tries) | 20 | 29 | **0** |
| Per post, median / p90 | 6.1 / 14.8 s | 3.8 / 4.8 s | **3.3 / 5.0 s** (46 requests, not 53) |
| Three blind judges: picked best (of 180) | 30 | 18 | **59** |
| Grades good / ok / bad | 78 / 74 / 13 | 79 / 50 / 9 | **104** / 37 / 12 |
| Usable by majority (line good or ok, or no line rightly) | 51 | 44 | 50 |

- **Post lines no longer block.** The grammar ends the attribution refusals. Its lines are judged best most often, and
  it is the fastest per post.
- Lost against Gemma: 5 posts Qwen now calls thin (one-line opinions such as "ben is here. memes have lost their
  meaning", a giveaway). The judges say Gemma and Qwen-off missed other posts the same way.
- Judged bad (2 of 3 judges): a quoted claim given to the wrong subject, and "Anthropic: Says new algorithm ..."
  (a bare "Says" after a subject reads as the subject speaking; about 18 of the 51 lines open that way, and the judges
  objected only once).
- "Said to ..." (8 lines) reads a little passive but was not marked down.

**Verdict after window 4:** post lines pass. Left before a switch: the load mark (67 s vs 60 s), and the owner's call on
Pair's wrong "no".

### Stage 2, window 5 (Dec 8, 10:37-10:44 UTC; load only)

Before the window, three read-only investigations found:
- Live, the load test's 9-at-once burst never happens. Topics and theme asks wait for an idle route, and the tagger is
  serial. Over 13.4 h on Gemma, at most 5 requests were open at once (2 or fewer 99 % of the time). 68 % of first reads
  carry one coin.
- Gemma's own live 16-coin reads took up to 78 s when they overlapped other work.
- The client had no queue. With `-np 1`, every request waited in llama-server's queue, and that wait counted against its
  120 s timeout (a timeout pauses the job with backoff).

Fix: LocalRoute `serial` (on for NARRATIVE_LOCAL_API=openai; Ollama unchanged). The client sends llama-server one
request at a time, in arrival order, so the timeout starts when a request is really sent. Queued requests count in
inFlight, so the topics and theme idle gates wait for them too. A request aborted while waiting leaves the line. Health
shows `queue` (waiting, lastWaitMs, maxWaitMs). `scripts/local-small-replay.mjs --route on` sends the burst through it.

The same burst as window 2 (2 topics, 1 Pick, 1 Pair, 5 coin reads incl. one of 16 coins; ~50k tokens in, ~3.5k out):

| Run | Whole burst | Slowest request (to answer) | Slowest model time (what the timeout measures) |
|---|---|---|---|
| Gemma, Ollama shared with live traffic | 61.8 s | 61.8 s | not separable |
| Qwen pinned, all at once (cold cache) | 108.7 s | 108.7 s (timeout 120 s) | same: the queue counts |
| Qwen pinned, through the serial route | 74.7 s * | 74.7 s | **20.3 s** |
| Qwen `-np 2 -c 33792`, all at once (cold) | 105.7 s | 105.7 s | same |

\* The route run repeated the identical burst, so 6 of 9 prompts were already cached (4-token prefills). On a fresh
burst it would take about as long as the first run.

- **Window 2's 67 s was flattered.** It ran right after the coin probe sent the same requests, so their prompts were
  cached. A cold burst costs Qwen about 45 s of prefill (~1,000 tok/s with the experts on the CPU) plus 63 s of writing
  (48-78 tok/s).
- **On a cold mixed burst, Qwen is slower than Gemma: about 108 s against 62 s.** The coin reads' instructions differ by
  engine (first, second, careful read) by design, and llama-server already restores a matching prefix from its RAM
  cache. Changing the prompts would save little.
- **Two slots: no.** Each slot wrote at 12-20 tok/s while the other worked, the burst took 105.7 s, and VRAM peaked at
  11.85 GB of 12.
- **The serial route is required for a switch.** Without it, a burst this size comes within 12 s of the 120 s timeout.
  With it, no request's own time exceeded 20.3 s, and a burst only drains, with no failures and no backoff.

**Verdict after window 5:** with the serial route, no request comes near the timeout (slowest 20.3 s of its own time).
But a large mixed burst drains more slowly on Qwen than on Gemma (about 108 s against 62 s), so after a backlog Qwen
catches up slower. Live traffic is far lighter than this burst. Owner's call: accept "each request's own time < 60 s,
0 failures" as the load mark, or ask for a live-shaped trial to measure backlog catch-up first.

### Stage 2, window 6 (Dec 8, 11:38-13:51 UTC; pictures on llama.cpp, and the Strata engine)

Ollama was down for the whole window (longer than planned: a quoting bug in the script never started Strata,
stopped runs left their node probes running, and Strata's launcher reported a failed start for a server that came up).
The tagger kept its queue (367 pending, 0 dropped) and recovers on its own.

**Pictures (llama.cpp + mmproj-BF16.gguf, 0.9 GB, downloaded with the owner's OK, SHA-256 checked):**

- With the pinned `--n-cpu-moe 25` the vision file does not fit: VRAM 11.9 of 12 GB, Windows spills into shared memory,
  prompt reading falls to 62-75 tok/s (from ~1000) and writing to 21 tok/s. `--n-cpu-moe 28` fits (11.4-11.8 GB) at
  ~860-1220 tok/s. serve-live.sh would need `--n-cpu-moe 28` whenever `--mmproj` is given.
- Coin reads, same 73 scored coins (146 pictures sent in careful reads):

  | Read | Gemma (pictures) | Qwen text-only (window 2) | Qwen with pictures |
  |---|---|---|---|
  | Quick | 57.1 % | 65.8 % | 63.0 % |
  | Plain | 69.4 % | 67.1 % | 67.1 % |
  | Careful | 71.8 % | 65.8 % | 57.5 % |
  | Unanswered | 21 | 0 | 0 |

  Pictures did not help Qwen's careful read (−8 points, inside the ±11 noise but not better). llama.cpp warns that
  Qwen-VL wants >= 1024 image tokens (`--image-min-tokens`); our thumbnails are 256 px. Untested.
- llama-server died once without a log line, 25 min into a picture run, while two probes (one a leftover) shared it.
  Not reproduced.

**Strata 0.2.29 (engine strata-q4-lite 0.1.77, CUDA 13), our UD-IQ4_XS file:**

- Install: Terminal 61 MB + engine 695 MB; one-time prepared copy `trunk40-UD-IQ4_XS.gguf` 19.9 GB (expert and PLE
  bytes unchanged; 302 small tensors rounded to its format, max |err| 0.0156). Inside the Claude app its files land in
  the app's virtualised `AppData\Local\Packages\Claude_...\LocalCache\Local\Strata`. `strata launch` reported a failed
  start twice; `strata serve --profile %LOCALAPPDATA%\Strata\launch\ud-iq4_xs-32k.json` works (ready in ~40 s, 2,847
  experts / 4.5 GB cached in VRAM, 10.4 GB used, `--parallel 1`, thinking off, MTP on).
- Speed: prompt reading ~2,700 tok/s (llama.cpp ~1000), writing 63-77 tok/s (38-51), a coin request ~18 s.
  The 9-request burst: **79.7 s** (llama.cpp cold 108.7 s, with the route 74.7 s; Gemma 61.8 s), 0 HTTP failures.
- **Structured output fails our requirement, as predicted:** without the Python `jsonschema` package Strata checks
  only that the answer is one JSON object; with it, a mismatch is an HTTP 502. The schema is never enforced while
  decoding. The preflight post line came back as a claim with no voice opener. In the coin reads 26 requests were
  answered but only 17 replies passed our checks; after the rejects the tagger backed off and the run stalled
  (idle 13:40-13:49), so the probe was stopped with no accuracy result.
- Not usable as the live engine until it ships grammar-constrained decoding (see Strata issue #3758 / PR #4222).

### Dec 9: scoring fixed, blind judges, Qwen-only variants (offline; no GPU, Ollama untouched)

The owner wants Qwen4. An analysis (scratchpad shapefix/: data/results.md, code/NOTES.md) found:
- **The probe flattered Gemma.** It left unanswered coins out of the count, and the plain and live runs scored
  different coin sets. Counted strictly (unanswered = wrong) on the live shape, Qwen leads: fair 73, Qwen
  65.8 / 67.1 / 65.8 against Gemma 49.3 / 58.9 / 69.9 (quick / plain / careful); all 150 coins, 60.7 / 58.0 / 59.3
  against 40.7 / 46.7 / 53.3.
- **Qwen's real live-shape loss** is 7-8 of 71 coins. All of them are reference-"none" coins: Qwen opens a "new" story for
  a coin's own product, or joins an [older] recalled story.
- **The live system text contradicts the grammar Qwen is sent:** "always fill every field", "refs/parody_of always
  given" against the trim notes. The schema is answer-first. Under trim, Qwen dropped the coin line on 57 of 76
  "none" entries (a bug for the site).
- **ref3 cannot hold "new"** (it is stored production reads), so every "new" answer is scored wrong.

**Blind judges** (3, majority; 80 disputed coins: all 40 reference-none coins plus 40 where Qwen and Gemma differ;
scratchpad shapefix/judges/; scored offline from the recorded w2 and gemma-live replies):

| Against the judges, strict | Quick | Plain | Careful |
|---|---|---|---|
| Qwen4, exact story | 63.8 % | 60.0 % | 58.8 % |
| Gemma, exact story | 26.3 % | 37.5 % | 43.8 % |
| Qwen4, kind only | 70.0 % | 66.3 % | 67.5 % |
| Gemma, kind only | 36.3 % | 40.0 % | 52.5 % |

- On judge-"none" coins they are level (Qwen 16-17 of 22, Gemma 15-20).
- On judge-"existing" coins Qwen names the story on 25-29 of 45, Gemma on 4-14.
- Qwen's careful-read misses: 10 existing coins answered "new", 8 answered "none".

Caveats:
- The judges are Claude agents.
- They saw every answer as an unattributed, shuffled candidate.
- The 80 coins were picked because they were disputed.

**Built (tests pass, off by default; Gemma's bodies byte-identical, checked on 28,776 request/option pairs):**
- **toOpenAI / openaiClientFactory options:**
  - `qwenText`: a Qwen-only system text. The OUTPUT paragraph is written from the schema actually sent. It adds an
    own-product rule ("a coin that only promotes its own product, app, ... is none unless ..."). Topics, about and nk
    "never decide kind". The rewrite is exact-once replacements; a missing anchor falls back to the plain text and is
    counted in `qwenTextMisses`.
  - `order: "evidence"`: n, line, then kind and the rest, with line required in every branch.
  - `keepNoneLine`: the line-drop fix on its own.
  - With tune, an option passed explicitly overrides TUNE.
- **local-model-probe:**
  - Strict scoring is the headline. It also reports the answered-only figure and a none/filed split, over three coin
    sets: fair, all, and `--coins`. `--labels` scores against the judges.
  - `--freeze <dump>` re-sends the recorded requests, so the narratives and recalls stay fixed while the DB moves;
    `--freeze-strict on`. Loose matches between copycat coins are refused.
  - `--replies-from <dump>` answers from the recorded replies, with no model. Replaying w2 and gemma-live reproduces
    every published figure.
  - Pass-through flags: `--qwen-text`, `--order`, `--keep-none-line`.
- **The window-7 script** (scratchpad shapefix/window7.sh, not run; Ollama stop/start lines need the owner's OK): frozen
  arms on the w2 requests.
  - Arms: 0 baseline; 1 keep-none-line; 2 qwen-text; 3 evidence; 4 qwen-text + evidence; 5 arm 4 with compact off;
    6a/6b arm 4 with card sampling, presence_penalty 0, seeds 1 and 2.
  - Each arm takes about 13 min. The default is `ARMS="4 2 3"` (~45 min); a second window would run `ARMS="1 5 6a 6b 0"`.

### Stage 2, window 7 (Dec 9, 05:52-06:34 UTC; frozen w2 requests, three arms)

Every arm re-sent the exact 41 requests of window 2 (`--freeze`, 41/41 exact matches), with `--tune on --shape live`
and greedy sampling. Ollama was stopped 05:52-06:34 and restarted in a new tab "Gemma Ollama :11435" (c189). Before
the window: pending 153, dropped 0. MTP draft acceptance was 0.80. Each arm took 13-14 min (w2 took 13). Outputs are in
scratchpad shapefix/w7/arm{4,2,3}.

| Strict, quick / plain / careful | w2 (before) | arm 2: qwenText | arm 3: evidence order | **arm 4: both** |
|---|---|---|---|---|
| Sonnet reference, fair 73 | 65.8 / 67.1 / 65.8 | 79.5 / 75.3 / 76.7 | 65.8 / 69.9 / 67.1 | **83.6 / 82.2 / 82.2** |
| Blind judges, 80 coins, exact story | 63.8 / 60.0 / 58.8 | 56.3 / 58.8 / 60.0 | 61.3 / 57.5 / 62.5 | 61.3 / 57.5 / 56.3 |
| Judges' "none" coins right (of 22) | 16 / 16 / 17 | 18 / 19 / 20 | 18 / 16 / 20 | **21 / 21 / 21** |
| Coins filed (of 150) | 110 / 104 / 106 | 97 / 93 / 92 | 103 / 96 / 98 | 87 / 82 / 86 |
| Wrong filings on judged coins | 15 / 14 / 17 | 13 / 10 / 10 | 13 / 13 / 11 | **7 / 8 / 9** |

For comparison, Gemma live on the same judged coins made 26 / 10 / 20 wrong filings.

- **qwenText drives the gain on the reference.** The evidence order adds to it, and also fixes the missing coin
  lines (line required on every coin).
- **Against the judges, the three arms are within noise of each other and of w2.** Arm 4 trades a few right filings for
  half the wrong ones: wrong filings drop from 15-17 to 7-9, and right "none" answers rise from 16-17 to 21 of 22.
- A wrong filing is silent and worse than an unfiled coin, which is asked again (see `--ids`). So **arm 4 is the
  candidate for TUNE.**
- Not run: arm 1 (keep-none-line alone), 5 (compact off), 6a/6b (card sampling), 0 (drift check).

### Stage 2, window 8 (Dec 9, 11:23-12:15 UTC; pictures, frozen window 6 requests, three arms)

The owner wants pictures improved, not turned off: reading the logo is how coins about the same thing under different
names are found.

**Why pictures hurt in window 6 (offline, from its recordings):** the logos are 256 px and clear (about 64 image tokens
each). Pictures changed 13 of 150 careful answers. The losses were reasoning, not resolution: new stories started from
a generic logo ("@", a dog with an "M", a drawn face), and joins made on one word written in a logo. Window 6 also
showed the gain: 무직타이거 (Korean, "unemployed tiger") joined "toffee the unemployed tiger" by its picture alone.

**Built:** `qwenPictures` (toOpenAI; probe `--qwen-pictures`; in TUNE since Dec 9, see below). The PICTURES section becomes
Qwen's own rules: a picture showing the same specific character, logo or event as a listed story makes the coin
"existing" whatever its name or language; a picture never starts a story on its own; a generic picture counts as no
picture; one word in a logo joins nothing by itself. Each "Picture of coin n=<n>:" line also names its coin
(`("name", "SYMBOL")`). A review found the first version also rewrote that phrase inside a coin's own text (reproduced,
fixed in c0763c5; the window's requests were unaffected: 246 lines rewritten for 246 pictures). serve-live.sh now
starts with `--n-cpu-moe 28` when given `--mmproj` (25 spills out of VRAM). VRAM peak 11.78 GB.

**Arms** (all TUNE = window 7's arm 4, on window 6's 41 recorded requests, 146 pictures in the careful reads; offline
replay 41/41 exact):

| Careful read | Sonnet ref, fair 73 | Old judges, 80 coins | Picture judges, 28 coins: exact / kind / wrong filings | s per careful request |
|---|---|---|---|---|
| Text only (window 7 arm 4, w2 requests) | 82.2 % | 45 | 8 / 10 / 8 | 16.7 |
| P1 pictures, shared picture text | 75.3 % | 48 | 13 / 18 / 11 | 23.3 |
| **P2 pictures + qwenPictures** | **80.8 %** | **48** | **14 / 19 / 7** | **22.5** |
| P3 = P2 + `--image-min-tokens 256` | 76.7 % | 45 | 7 / 13 / 15 | 26.9 |

- **Picture judges:** 3 new blind Claude judges, logos shown, on the 30 coins whose careful answers differ between
  these four (28 with a 2-of-3 majority; scratchpad pics/judge). The old judges saw text only.
- **P2 is the best picture read and beats text only on the disputed coins.** Logo joins it got right: 무직타이거 to
  "toffee the unemployed tiger", catwithblunt / catwifblunt to "blunt cat meme", Ishi-go coins to "ishigo dog statue",
  Groktimus, SHILLD. It still misses some Ishi copies ("none") and puts both MOG coins under "huss slang" (#20) instead of
  "mog slang word" (#2859).
- **More picture tokens hurt** (P3: twice the wrong filings) and cost 4 s more a request. `--image-min-tokens 1024`
  would not fit an 8-coin careful read in -c 16896.
- **Cost:** pictures add about 6 s to each careful request (22.5 against 16.7 s), from the image encoder and the
  28 CPU expert layers the vision file needs. Only careful reads carry pictures.
- **Caveat:** text only ran on window 2's recorded requests and the picture arms on window 6's: the same coins and
  batches, but a few offered stories differ.

**Logo reuse (offline, no model):** a perceptual hash of the 64 px logos of the 9,037 coins tagged in the 48 h before
the window: 479 groups of near-identical logos span more than one name (2,459 coins), and most of those coins were
filed "none" one by one (Elonsan / Elon-Chan / Elon-san; Space Inu / Space Dog / Space Puppy; Rizzomas / Rizomas).
Some groups are false matches on simple logos. Offering a coin the stories of coins with the same logo (recall by
logo) is the larger lever for the owner's goal; not designed or built.

**Decision (Dec 9, owner):** `qwenPictures` is part of TUNE, so it is on with `NARRATIVE_LOCAL_TUNE=on`; `qwenPictures: false`
turns it off.

## Stage 3 - into main (Opus, ~30 min; owner says commit/push)

- Never check out the branch in the live tree or run the server from the worktree.
- Cherry-pick the branch commits onto main in C:\Dev\sporepad\spore, after `git status`: the uncommitted WAVE_THEMES
  files (index.mjs, lib/coinrows.mjs, lib/themes.mjs, README, tests) stay as they are and stay uncommitted; resolve any
  overlap by hand. Run the full test suite (the three timing tests that also fail on main are known).
- Commit with the usual trailer; push only when the owner says.

## Stage 4 - cut-over runbook (~20 min with the server's boot; owner approves the whole runbook first)

1. Baseline as rates: run `scripts/health-log.mjs` for at least an hour before the switch (Gemma), so failed share,
   coins filed, quorum agreeRate/escalated/carefulGaveUp, post lines kept/dropped and headers written are per hour
   (running totals since the last restart cannot be compared with the new process). Keep it running through the trial.
2. Back up `local/server.env` (copy, dated). Edit only these lines:
   `NARRATIVE_LOCAL_API=openai`, `NARRATIVE_LOCAL_URL=http://127.0.0.1:8090`, `NARRATIVE_LOCAL_MODEL=qwen4-35b-a3b`,
   plus `NARRATIVE_IMAGES=off` if decision 1a. `NARRATIVE_LOCAL` stays `fallback` (Claude first when it answers).
3. Stop Ollama (`taskkill /IM ollama.exe /F`), confirm VRAM is free.
4. Start llama-server in its own named terminal tab with the pinned script (stage 1 item 7); wait for `/health` ok;
   check `/props` (n_ctx 16896, total_slots 1, vision as decided) and VRAM.
5. Restart the server (the usual recipe: Ctrl-C its tab, never close it; check 8793 is free; start
   `node --env-file=local/server.env ... spore/server/index.mjs` from C:\Dev\sporepad with the usual env files; boot
   ~1.5-2.5 min). Nothing else may call :11435 from now on (probes default to it: pass `--api openai`).
6. First 15 min: health `narrTags.local.api = openai`, `routing = local`, `ok` rising, `failed` flat, no `too_large`
   or `timeout` burst, `vision` as decided, quorum and post lines moving.

## Stage 5 - trial (24 h) and what to watch

**Claude may come back mid-trial.** With `NARRATIVE_LOCAL=fallback` one request tries Claude every 10 min; if credits
return, every job switches to Claude without notice and the trial would measure the wrong model. Watch
`narrTags.local.routing` and `sinceFallbackAt` in every check: if routing turns `claude`, the trial pauses (count only
filings stored under model `qwen4-35b-a3b`) and the owner decides whether to continue. Alternative (owner decision):
run the trial with `NARRATIVE_LOCAL=on` (Qwen4 only, Claude never tried, even if credits return).

From the health log, every few hours and at 24 h, against the Gemma rates:
- local failed share per hour (Gemma ~5%), lastError (watch `timeout`), p50/p95 request time, queue backlog (pending);
- quorum agreeRate / escalated / carefulGaveUp; unanswered and gave-up counts;
- answerChecks drops; post lines kept vs dropped; headers written vs refused;
- a by-hand look at 50 new Qwen4 filings (same story as their siblings? any coin filed under an unrelated story?).

**Roll back** on any of: failed share > 10% for an hour; timeouts in more than 2% of requests for an hour; a backlog
growing for 2 h; more than 2 of the 50 filings
plainly wrong (a wrong filing is worse than an unanswered coin); post lines or headers kept rate clearly below Gemma's;
any llama-server crash loop. Success at 24 h: the owner decides to keep it; then delete nothing yet (keep Gemma for a
week as the rollback).

## Rollback (~10 min)

1. Restore the backed-up `server.env` (or set `NARRATIVE_LOCAL_API=ollama`, URL :11435, model `gemma4:12b`,
   `NARRATIVE_IMAGES` as before).
2. Stop llama-server (`taskkill /IM llama-server.exe /F`); start Ollama with the usual command
   (OLLAMA_MODELS, OLLAMA_HOST=127.0.0.1:11435). Gemma's first request carries num_ctx 16384, as always.
3. Restart the server. Rows Qwen4 filed stay stored under model `qwen4-35b-a3b` (narrtags stores the model): the owner
   decides whether to keep them or have them read again.

## If llama-server dies during the trial

Its tab can vanish when the app restarts (as Ollama's did). Requests then fail as network errors, the engines pause
and retry; nothing is filed wrongly, but all local work stops. Check `curl 127.0.0.1:8090/health` at the start of any
turn that touches the stack; if it is down, **report it and ask the owner** before restarting it (with the pinned
script only, so the flags cannot drift). Do not start Ollama while llama-server runs.

## Top risks

1. **Untested text jobs.** Post lines, headers, topics and themes have never run on Qwen4; one bad job can degrade
   reader-facing text. Stage 2 gates each, and decision 2 can keep a weak one off.
2. **Pictures.** Without vision careful reads lose the picture; with the mmproj VRAM is tighter (s/coin may rise).
3. **One GPU, one model.** Anything else on the GPU (a game, video) slows every job 2-10x; llama-server holds ~11.2 GB
   for as long as it runs, and a stray call to Ollama would load Gemma beside it.
4. **Small accuracy sample.** 73 scored coins, ±5 points between identical runs; the trial's by-hand check and
   rollback triggers cover what the probe cannot.

## Time

Stage 1 ~4-5 h, stage 2 ~3-4 h in short windows, stage 3 ~30 min, stage 4 ~20 min, stage 5 24 h. About one working day plus the trial.

## Review (Dec 8)

Two independent reviewers (code claims; operational safety) checked the first draft against the code, each finding
verified by a separate skeptic. Ten held and are folded in above: pictures handled by the engine, not dropped in the
client (hadImg, line checks, #picAsk); exactCoins behind the tagger check (topics schema untouched); /props read with a
TTL and "unknown" handling, the real no-mmproj status code checked by hand; one pinned llama-server command with
`-np 1`; coin reads re-measured with live-shaped requests (topics, refs, kind); the Claude re-try that could switch the
trial to Claude unnoticed; the load test with the live mix and a < 60 s pass mark; baselines as rates from a health log
(counters reset on restart; p95 added); stage 2 in short windows (all tagging stops while Ollama is down); a dead
llama-server reported to the owner, not restarted unasked.

Not taken (refuted by the verifiers): image tokens breaking the context margin (thumbnails are 42-108 tokens and the
estimate is deliberately high); health counters living in the client (the triggers use LocalRoute's own counters);
unanswered coins escaping the trial check (stage 5 already counts unanswered and gave-up); a second Ollama install
being killed by taskkill (none exists on this machine).
