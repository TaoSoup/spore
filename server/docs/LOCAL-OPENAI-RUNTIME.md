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
