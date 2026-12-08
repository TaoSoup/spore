# Local model behind an OpenAI-compatible server (Qwen4-35B-A3B test)

Status: **not wired into the server.** `lib/local-openai.mjs` is used only by `scripts/local-model-probe.mjs --api openai`.
The live tagger still talks to Ollama (`lib/local-model.mjs`). The owner says when to integrate.

## Why not Ollama for this model

Qwen4-35B-A3B is a mixture-of-experts model with 35B total parameters and about 3B active per token. At 4 bits it is
far bigger than 12 GB of VRAM. llama.cpp's `llama-server` keeps the shared layers and KV cache on the GPU and the
experts in system RAM (`--n-cpu-moe`), so only the ~3B active part is read per token. Ollama has no per-expert
placement, and its `qwen4:35b-a3b` tag is about 36 GB.

## About "openjev" and "Strata" (research, Dec 7)

- **openjev** is not a faster runtime. The name belongs to open copies of TypeSafe's "Jev" decision API: the model
  scores a fixed list of options in one forward pass and generates no answer text. The `openjev/openjev` weights are
  27B and CC BY-NC (non-commercial), and their smallest file is 16.5 GB. That is too big for 12 GB and not usable
  here. The *method* is what helps us, and `chooseOption` implements it: one token (the option's letter), read from
  `top_logprobs`.
- **Strata** (`Niko1221/Strata`, MIT, Windows installer) is a MoE runtime with Qwen4 packs. Its only pack sized for
  12 GB (Compact) agrees with BF16's next token only 89.3% of the time, its JSON output is not grammar-constrained,
  and the Balanced pack does not fit on C:. It is worth a later A/B test against llama-server, not first choice. It
  also speaks `/v1/chat/completions`, so the same client and probe work with it.

## Parameters

Model: `unsloth/Qwen4-35B-A3B-GGUF`, quant **UD-IQ4_XS** (~32 GB, 95.2% of BF16 quality). Fallback: UD-IQ3_XXS
(~28.7 GB). Not UD-IQ2_XXS (accuracy drops 1.8 points, top-1 84%).

**Disk:** neither file fits in the ~22 GB free on C:, and the live database is on C:. Do not download to C:
without first freeing room, and always keep ≥15 GB free for the DB and WAL.

Server (llama.cpp CUDA build from Dec 3, 2026 or later, which has Qwen4 support, PR #33626):

```
llama-server -m <models dir>\Qwen4-35B-A3B-UD-IQ4_XS-00001-of-0000N.gguf ^
  --host 127.0.0.1 --port 8090 --alias qwen4-35b-a3b ^
  -ngl all --n-cpu-moe 40 -ot per_layer_token_embd=CPU ^
  -fa on -ctk q8_0 -ctv q8_0 ^
  -c 16384 -np 1 -t 8 -b 2048 -ub 2048 ^
  --reasoning off --jinja
```

- Port 8090: 11435 is Ollama, 4173 the site.
- `--n-cpu-moe`: lower it until VRAM is about 0.5 GB short of full, because more experts on the GPU means faster
  decoding. Also try `--fit on` with no `--n-cpu-moe`.
- `-t 8` matches the i9-13980HX's 8 performance cores. Also try 16.
- MTP speculative decoding is off at first. It slowed decoding on several low-VRAM machines. A/B test it later.
- Thinking is off server-wide (`--reasoning off`) and again in every request (`chat_template_kwargs`).
- Sampling: temperature 0 by default (the same as the Gemma requests, so the comparison is fair). `--sampling qwen`
  uses the card's non-thinking values (0.7 / 0.8 / 20 / 0 / presence 1.5). Measure both.
- VRAM: Gemma on Ollama holds ~8-11 GB while loaded. Unload it, or pause the tagger, before starting llama-server.

## Test (speed and accuracy, read-only on the DB)

The same 150 coins as the earlier Gemma probe. The reference is the Claude careful read; agreement and run time are
written to `local.md`.

```
node scripts/local-model-probe.mjs --db <spore.sqlite> --ref <earlier quorum.json> --out <dir>/gemma --model gemma4:12b --host http://127.0.0.1:11435
node scripts/local-model-probe.mjs --db <spore.sqlite> --ref <earlier quorum.json> --out <dir>/qwen4 --api openai --host http://127.0.0.1:8090 --model qwen4-35b-a3b
node scripts/local-model-probe.mjs ... --api openai ... --sampling qwen
```

Pass mark to integrate: agreement with the Claude careful read at least Gemma's (61.5% quick read), with time per
request no worse than 1.5× Gemma's. Otherwise Qwen4 stays off.

## Results (Dec 7, RTX 4080 Laptop 12 GB, llama.cpp b13054)

Placement: `--n-cpu-moe 24` is the fastest setting that fits (11.6 GB VRAM). At 20 the model overflows VRAM and runs
10× slower. With all 40 layers' experts in RAM it reads 426 prompt tokens/s and writes 23 tokens/s. At 24: 830-860
prompt tokens/s and 37-40 tokens/s generated. `-t 16` was slower than `-t 8`.

Probe: the same 150 coins (Sonnet careful reads, Nov 30-Dec 1), text only for both models, temperature 0. 73 coins
were scored; the rest named a story the probe did not offer.

| Read | Gemma 4 12B (Ollama) | Qwen4-35B-A3B IQ4_XS |
|---|---|---|
| Quick read (production) | 64.1% (41/64) | **72.9%** (43/59) |
| Quick, coins Sonnet filed | 40.7% (11/27) | **75.0%** (18/24) |
| Quick, coins Sonnet left out | **81.1%** (30/37) | 71.4% (25/35) |
| Plain first read | 77.8% (49/63) | **80.8%** (59/73) |
| Careful read | 72.9% (43/59) | 74.1% (40/54) |
| Coins left unanswered (quick / careful) | 12 / 17 | 18 / **42** |
| Run time | 11 min (GPU shared with the live tagger) | 11 min (GPU to itself) |

Qwen4 files coins into the right story far more often. But it skips more coins in a batch: 42 of 150 went
unanswered in the careful read. The samples are small, so differences under ~10 points are within noise.

### Skipped coins fixed (Dec 7, second test)

Cause: in 7 careful-read requests of 8 coins, Qwen4 answered coin 1 in full and then closed the `coins` list
(`end_turn`, nothing cut off). The schema allowed a list of any length, so the grammar let it stop. Fix
(`exactCoins` in lib/local-openai.mjs): when a request's coins are numbered 1..k, the schema sent has exactly k
entries (`prefixItems`, each `n` const to its number, minItems = maxItems = k). llama-server refuses `items: false`,
so it is left out; maxItems caps the list.

| Read | Gemma 4 12B | Qwen4 before | Qwen4 with the fix |
|---|---|---|---|
| Quick read | 64.1% (41/64) | 72.9% (43/59) | **78.1% (57/73)** |
| Plain first read | 77.8% (49/63) | 80.8% (59/73) | **80.8% (59/73)** |
| Careful read | 72.9% (43/59) | 74.1% (40/54) | **76.7% (56/73)** |
| Coins unanswered (quick / careful) | 12 / 17 | 18 / 42 | **0 / 1** |

With the fix every coin is scored. A note on repeat runs: two runs at temperature 0 differed by about 5 points on the
quick read (72.9% and 78.1%), because llama-server's batching is not bit-for-bit repeatable. Treat about ±5 as noise.

## Speed-ups tested (Dec 7-8)

Method: the 12 quick and careful requests (144 coins) of a probe run, captured with `--dump`, are replayed with
`scripts/local-replay-bench.mjs`. Results are seconds per coin and the share of coin answers equal to the captured run.
Two baseline runs agree on about 88% (127/144), so that is the noise level.

| Setting | s/coin | vs base | Same answers | Notes |
|---|---|---|---|---|
| Base (`--n-cpu-moe 24`) | 1.54 | - | 127/144 | 45 tok/s generated |
| MTP, 2 draft tokens (`--spec-type draft-mtp --spec-draft-n-max 2`, `--n-cpu-moe 25`) | 1.31 | -15% | 116/144 | 86-88% of drafts accepted |
| **MTP, 3 draft tokens** | **1.25** | **-19%** | 119/144 | 84% accepted, 62 tok/s |
| MTP, 4 draft tokens | 1.43 | -7% | 121/144 | 78% accepted |
| n-gram (`ngram-mod`) | 2.95 | +92% | 117/144 | 11% accepted: slower |
| MTP 3 + n-gram | 5.90 | +283% | 119/144 | VRAM full (11.96 GB) |
| Short keys (`--compact`) + MTP 3 | 1.69 | not comparable | 109/144 | GPU shared, see below |
| MTP 3, run again | 2.23 | not comparable | 119/144 | GPU shared |

The last two rows ran after other programs began using the GPU (a game client and browsers had started), so they
cannot be compared with the rows above. Short keys cut the output by only 15% (9,000 to 7,600 tokens), not the hoped
~40%: values and JSON syntax tokenise more densely than the character count suggested. Short keys and parallel
requests still need a clean test, and so does accuracy with MTP 3.

### Clean round (Dec 8, PC idle, Ollama stopped)

Same replay (12 requests, 144 coins), nothing else on the GPU. `--lean` sends one schema branch per kind (`anyOf`), so a
"none" coin no longer writes empty id/title/theme/retitle fields; `--compact` sends short JSON keys. Both are mapped back
to the normal reply shape before parsing.

| Setting | s/coin | Same answers | Output tokens |
|---|---|---|---|
| MTP 3 | 1.21 | 119/144 | 8,999 |
| MTP 3 + lean | 1.02 | 106/144 | 7,559 |
| MTP 3 + compact | 1.11 | 109/144 | 7,616 |
| **MTP 3 + lean + compact** | **1.04** | **117/144** | **6,664** |
| MTP 3 + lean, two requests at once (`-np 2 -c 32768`, `--conc 2`) | 0.95 | 101/144 | 7,250 |

Two at once gains only ~7% (generation drops from ~60 to 35 tok/s per request, VRAM 11.4 GB), so one slot stays.
About 75% of MTP drafts are accepted.

Full accuracy probe (ref3, 73 scorable coins, same scoring as above):

| Run | Quick | Plain | Careful | Unanswered (quick / careful) | Model time | s/coin |
|---|---|---|---|---|---|---|
| Gemma 4 12B (Ollama) | 56.2% | 72.6% | 58.9% | - | 339 s | 0.75 |
| Qwen4 base | 78.1% | 80.8% | 76.7% | 0 / 1 | - | 1.40 |
| Qwen4 MTP 3 + lean | 76.7% | 80.8% | 74.0% | 3 / 1 | 449 s | 1.00 |
| **Qwen4 MTP 3 + lean + compact** | **75.3%** | **80.8%** | **76.7%** | **0 / 1** | **413 s** | **0.92** |

The fast settings stay within the ±5 point noise of the base run and well ahead of Gemma. Recommended setting:
`--n-cpu-moe 25 -c 16384 -np 1 --spec-type draft-mtp --spec-draft-n-max 3` on the server, lean + compact on the client:
about 34% faster than base, about 1.2x Gemma's time per coin.

### Trimmed replies and CPU threads (Dec 8, round 3)

`--trim` drops the empty filler Qwen4 wrote: `n` on every entry (the tuple position says it; the client puts it back),
the empty line on "none" coins and the empty retitle on "existing" coins (both made optional). `--trim fields` (bench:
`--trim-fields`) keeps `n` and only makes the two empty parts optional.

Replay (12 requests, 144 coins, MTP 3 + lean + compact):

| Setting | s/coin | Output tokens | Same answers | Lines written |
|---|---|---|---|---|
| Lean + compact, 8 threads | 0.99 | 6,664 | 117/144 | 103 |
| + trim, 8 threads | 0.83 | 5,392 | 96/144 | 93 |
| + trim, 12 / 16 / 24 threads | 0.87 / 0.84 / 0.81 | 5,392 | 96/144 | 93 |

Threads make no real difference (CPU memory bandwidth, not cores, limits the experts on the CPU): keep `-t 8`.

Full accuracy probe (ref3, 73 scorable coins):

| Run | Quick | Plain | Careful | Unanswered (quick / careful) | s/coin | Lines |
|---|---|---|---|---|---|---|
| Lean + compact | 75.3% | 80.8% | 76.7% | 0 / 1 | 0.92 | 321 |
| + trim (no `n`) | 74.0% | 72.6% | 74.0% | 1 / 3 | 0.80 | 309 |
| + trim fields (keeps `n`) | 78.1% | 79.5% | 74.0% | 9 / 1 | 0.86 | 314 |

Dropping `n` costs accuracy on all three reads (plain -8 points, beyond the noise): writing the number keeps each
answer tied to its coin. Keeping `n` holds accuracy within noise for 7% less time. Its 9 unanswered quick coins all came
from one batch of repeated copies (Trumpmas, Longcat, MOG), where the model answered the copies as "existing" with id 0
(not a real story): the same id-0 answers appear in earlier untrimmed captures, so this is a model habit, not the trim.
A schema that only allows the offered story ids for "existing" would stop it (not built).

### Copies of a new story (Dec 8, id-0 fix)

In a batch with several copies of one coin (Trumpmas, Longcat, MOG), Qwen4 made the first copy "new" and answered the
others "existing" with id 0: that story has no id yet, so readReply dropped them (9 unanswered quick coins in one run).

| Fix (all with MTP 3 + lean + compact + trim fields) | Quick | Plain | Careful | Unanswered (quick / careful) | Invalid ids | s/coin |
|---|---|---|---|---|---|---|
| None | 78.1% | 79.5% | 74.0% | 9 / 1 | 10 | 0.86 |
| `--ids on` (existing id = enum of offered ids) | 78.1% | 79.5% | 74.0% | 0 / 0 | 0 | 0.84 |
| `--same-new on` (a note: copies of a new story are "new", same title) | 75.3% | 78.1% | 75.3% | 0 / 4 | 4 | 0.83 |
| `--same-new on --ids on` | 75.3% | 75.3% | 75.3% | 0 / 0 | 0 | 0.79 |

The id enum alone turned the copies into a wrong story (2991 for every copy): a silent wrong filing, worse than an
unanswered coin, which is asked again. With the note every copy is "new" with its first copy's title. With the note and
the enum, 3 of the 4 leftover invalid ids became the right "new" answer and 1 (Sake, a coin with no text) was forced
into an unrelated story ("singularity dot com"). Recommended: `--same-new on`, enum off (an invalid id stays unanswered
and is asked again). Accuracy is within the ±5 noise in every row.
