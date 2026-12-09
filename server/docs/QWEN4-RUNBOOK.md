# Qwen4 trial runbook (Stage 4 cut-over, Stage 5 trial, rollback)

Dec 9 2026. Approved by the owner with the trial counters first (P1, done); each step still waits for the owner's
"go" at P3. Main holds the code (de81003: the OpenAI-compatible route, TUNE with the Qwen text, evidence order and
Qwen picture rules; 1f742db: the trial counters). Nothing here changes code: it changes which model the running
server asks, and is undone in about 10 min.

**Decisions already taken (owner):** Qwen only (`NARRATIVE_LOCAL=on`: Claude is never tried, even if credits
return; the review traced every model call and none reaches Claude under these settings); pictures on
(`NARRATIVE_IMAGES` stays on; llama-server starts with the vision file); TUNE on (the default with the openai route).

**Who does what:** Claude runs the steps in this session and reports after each one. The owner picks the start time:
no game or video on the GPU for the 24 h (it slows every job 2-10x, and llama-server with pictures needs ~11.8 of the
12 GB).

**What the trial runs on Qwen:** every coin read (quick/batch, quorum second read, careful read with pictures), post
lines, story headers, topic tags and the WAVE_THEMES shadow asks (links and Pair), all through one serial queue on
llama-server's single slot. First and quorum reads never carry pictures; only careful reads do.

## Before the switch

**P1. Trial counters: done (owner chose option A; 1f742db on main, reviewed, tests).** The health page now shows,
in `narrTags.local`, `failedBy` (failures by class: timeout, network, server_error, too_large, ...) and, on the openai
route, `textMisses` / `picturesMisses` (requests whose Qwen text or Qwen picture rules fell back to the shared text) and
`thinkingLeaks`; in `narrTags.images`, `carefulSent` (pictures the careful reads sent; `sent` counts first reads,
which never carry pictures with batching, so it stays 0). scripts/health-log.mjs records these plus the serial queue,
post lines kept and local, headers unsupported and local, answer checks, topics and theme asks; `--report` adds a
`timeoutShare` per window and makes the `--out` folder itself.

**P2. Baseline (Gemma, at least 1 h, on the same code as the trial).** The live server (pid 37804, up since Dec 7)
runs code from before the merge. So that the baseline and the trial differ only by the model:
1. Restart the server on main **without** the trial file (step 3 and step 4 below, minus
   `--env-file=local/qwen4-trial.env`). Gemma keeps serving; tagging pauses ~2-3 min for the boot.
2. In a new terminal tab, cwd `C:\Dev\sporepad`:

       node spore/server/scripts/health-log.mjs --out local/qwen4-trial/health.jsonl --every 10

   After a minute the file has one line (check). It reads /api/health every 10 min and writes only that file; it keeps
   running through the trial and any rollback (a restart starts a new run inside the file; `--report` sums across
   restarts). Never stop this tab during the trial.
3. After an hour or more: `node spore/server/scripts/health-log.mjs --report local/qwen4-trial/health.jsonl --hours 1`
   gives Gemma's per-hour rates.

**P3. Go / no-go (Claude checks, reports, waits for the owner's "go"):**
- `git -C spore log -1` is the runbook's commit or later (after 1f742db); `git -C spore status` shows only: modified
  server/README.md, server/docs/THEME-CARDS-SPEC.md, server/index.mjs, server/lib/coinrows.mjs, server/lib/themes.mjs,
  server/test/themes.test.mjs; untracked server/docs/PAIR-STORIES-SPEC.md.
- C: has 10 GB+ free; server, site and Ollama answer (8793, 4173, 11435); `nvidia-smi` shows only Ollama's processes
  (Ollama's GPU runner is itself named `llama-server.exe`, under `...\Programs\Ollama\lib\ollama`) and the desktop.
- The baseline has at least 6 snapshots.

**P4. The trial settings file (new; server.env is never edited).** Create `local/qwen4-trial.env` with exactly:

    NARRATIVE_LOCAL=on
    NARRATIVE_LOCAL_API=openai
    NARRATIVE_LOCAL_URL=http://127.0.0.1:8090
    NARRATIVE_LOCAL_MODEL=qwen4-35b-a3b
    NARRATIVE_LOCAL_CTX=16384
    NARRATIVE_LOCAL_TIMEOUT_MS=120000

It is loaded last on the server's command line, and Node lets the last `--env-file` win (checked on this machine's
Node 24.13.1), so these six lines override server.env and nothing else changes. Rollback = start without it.
`NARRATIVE_LOCAL_TUNE` is not set (on by default with openai). The timeout is set explicitly so the trial does not
depend on what server.env holds for Gemma: 120 s, counted from when a request is really sent (the serial route's
queue wait does not count); window 5 measured no request over 20 s of its own time.

## Cut-over (~15-20 min; all tagging pauses from step 1 to step 4)

Write down the start time in UTC (the trial window, used by the rollback).

1. **Stop Ollama.** Ctrl-C in its terminal tab (today c190; `list_terminal_tabs` to confirm). Then list what is left:

       Get-CimInstance Win32_Process | Where-Object Name -match 'ollama|llama-server' | Select-Object ProcessId, Name, CommandLine

   Stop any `ollama.exe`, and any `llama-server.exe` whose path is under `\Programs\Ollama\` (Ollama's runner), **by
   pid** (`Stop-Process -Id <pid> -Force`). `nvidia-smi`: used memory drops to the desktop's (under ~1.5 GB). The live
   server keeps running; its local requests fail as network errors and the tagger backs off (nothing is filed
   wrongly, seen in windows 2-8).
2. **Start llama-server** in a new terminal tab, cwd `C:\models\qwen4`:

       & 'C:\Program Files\Git\bin\bash.exe' /c/models/qwen4/serve-live.sh --mmproj /c/models/qwen4/mmproj-BF16.gguf

   The pinned script (`--n-cpu-moe 28` with the vision file, `-c 16896`, `-np 1`, MTP 3, alias `qwen4-35b-a3b`)
   refuses to start if :8090 already answers, waits for `/health` ok (up to 4 min) and logs to
   `C:\models\qwen4\server-live.log`. The tab then shows a prompt again, but llama-server still belongs to it: never
   Ctrl-C, stop or close this tab; stop llama-server only as in Rollback step 2. Record the tab id. Then check:
   - `curl http://127.0.0.1:8090/props`: `n_ctx` 16896, `total_slots` 1, `modalities.vision` true;
   - `nvidia-smi`: at most ~11.8 GB (11,800 MiB) used (window 8 peak 11.78 GB). Above that: stop and roll back.
     Windows spills into shared memory instead of failing (window 6: 11.9 GB used, prompt speed fell from ~1,000 to
     ~70 tokens/s), so also check after the first careful requests (step 5) that llama-server's log shows prompt
     speeds in the hundreds of tokens/s, not ~70.
3. **Stop the server.** Find its tab with `list_terminal_tabs`. If the tab is this session's: `stop_terminal_tab`
   (Ctrl-C) and wait for "bye"; never close a tab before its process ended. If not: ask the owner, or stop it by pid
   as on Dec 4/7. Check port 8793 is free (`netstat -ano | findstr :8793`).
4. **Start the server** in a new terminal tab, cwd `C:\Dev\sporepad`:

       node --env-file=local/server.env --env-file=local/helius.env --env-file=local/helius-ws.env --env-file=local/helius-user.env --env-file=local/qwen4-trial.env --disable-warning=ExperimentalWarning spore/server/index.mjs

   Boot takes ~1.5-2.5 min before :8793 listens; that is not a hang. The site (:4173) needs no restart.
5. **First 15 minutes** (Claude reads `/api/health` every few minutes and reports):
   - `narrTags.local`: `mode` "on", `api` "openai", `model` "qwen4-35b-a3b", `url` "127.0.0.1:8090", `vision` "yes";
     `ok` rising, `failed` flat; `queue.waiting` not climbing; `p95Ms` under ~60 s. (Mode "on" has no `routing`.)
     `failedBy.timeout` and `failedBy.too_large` at 0 or near; `textMisses` and `picturesMisses` 0.
   - `narrTags.quorum.bReads` and `agree` moving; `narrTags.pausedMs` 0.
   - `postLines.local.answered` and `storyLinks.headers.local.answered` rising.
   - Pictures: `narrTags.images.carefulSent` rising. Do **not** use `narrTags.images.sent` (always 0 with batching).
   - `nvidia-smi` stable and prompt speeds normal in llama-server's log; no "error" lines there.
   Anything wrong: roll back, then look.

## Trial (24 h) and what to watch

Claude checks at about 1 h, 4 h, 12 h and 24 h, plus `queue.waiting` every hour or so while the session is active,
and at the start of any turn that touches the stack (`curl 127.0.0.1:8090/health` and `:8793/api/health` first).
Against Gemma's baseline (`health-log.mjs --report ... --hours 1`):
- local failed share and timeout share per hour (Gemma ~2-5% failed), failures by class, p50/p95, the queue;
- quorum `agreeRate` / `escalated` / `carefulGaveUp`; `narrTags.gaveUp`, `pending`;
- Qwen text and picture-rule fallbacks (`textMisses`, `picturesMisses`): expected 0;
- answer-check drops; post lines kept vs dropped; headers written vs dropped and unsupported;
- theme asks: `coinRows.waveCards.themes` requests/failed/malformed/pendingAsks: under one slot they may wait
  behind coin reads; a growing `pendingAsks` alone is not a rollback reason (shadow only), but report it;
- **by hand, at 4 h and 24 h:** 50 coins filed by Qwen (`coin_tags.model = 'qwen4-35b-a3b'`, newest first,
  read-only query on local/data/spore.sqlite) against their story: same story as the siblings? any coin under an
  unrelated story? any copy filed "none" that its logo plainly ties to a story? Also a look at the story headers and
  post lines written in the trial window.

**Roll back** on any of: local failed share over 10% for an hour; timeout share over 2% for an hour; the queue growing across two hourly checks;
more than 2 of the 50 filings plainly wrong (a wrong filing is worse than an unanswered coin); post lines or headers
kept clearly below Gemma's rate; text or picture-rule fallbacks above a handful; a llama-server crash loop; VRAM
above 11.8 GB or prompt speeds collapsing to ~70 tokens/s.

**If llama-server dies** (its tab can vanish when the app restarts): requests fail as network errors, the engines
pause and retry, nothing is filed wrongly, but all local work stops. Claude reports it and asks the owner before
starting it again, with the pinned script only. Never start Ollama while llama-server runs (both would load on the
GPU).

**At 24 h** the owner decides: keep Qwen (Gemma and Ollama stay installed for a week as the rollback; nothing is
deleted), or roll back. Write down the end time in UTC.

## Rollback (~10 min)

1. Stop the server (as in step 3).
2. Stop the trial's llama-server by pid (`Get-CimInstance Win32_Process | Where-Object Name -eq 'llama-server.exe'`:
   the one under `C:\tools\llama.cpp`), `Stop-Process -Id <pid> -Force`; then close its tab. `nvidia-smi`: memory
   free.
3. Start Ollama in its own tab:

       $env:OLLAMA_MODELS = 'C:\Users\denni\.ollama\models'; $env:OLLAMA_HOST = '127.0.0.1:11435'; & 'C:\Users\denni\AppData\Local\Programs\Ollama\ollama.exe' serve

4. Start the server with the step 4 command **without** `--env-file=local/qwen4-trial.env`: the same settings as
   before the trial, on the same code as the baseline. Gemma's first request carries num_ctx 16384, as always.
5. Check `narrTags.local`: `mode` "fallback", `model` "gemma4:12b", `url` "127.0.0.1:11435", `api` "ollama", `ok`
   rising.

**What Qwen leaves behind.** Coin filings and post lines are stored under model `qwen4-35b-a3b` and can be found and
read again. Story headers are stored as written by "local", the same as Gemma's; topic tags, WAVE_THEMES
`tag_links` and new narratives carry no model. All of those written between the trial's start and end times came
from Qwen: if the owner rolls back, select them by their time columns in that window to review or have them asked
again. Nothing is deleted without the owner's word.

## Not in this runbook

- No push, no deploy of sporepad.com, no wallet action, no change to server.env, no switch changed other than the six
  lines above.
- Logo recall (offering a coin the stories of coins with the same logo): the bigger lever found in window 8; needs
  its own design.

## Review (Dec 9)

Three reviewers (code claims; Qwen-only coverage; operations on this machine) checked the first draft, each finding
checked by a separate skeptic. 13 held and are folded in: the picture counter that never moves with batching; no
timeout, queue, post-line-kept or header counters in the health log (built as P1, 1f742db); the missing log folder; VRAM limit 11.8 GB
plus a spill check; Ollama's runner named llama-server.exe (stop by pid); the timeout set explicitly; WAVE_THEMES
asks are a Qwen workload too; what headers/topics/theme links Qwen leaves unmarked; the exact git status; broken
cross-references. Taken although refuted as a defect: the baseline on the same code as the trial (P2.1). Refuted:
llama-server dying with its tab as a defect (kept as a caution in step 2).
