# Qwen4 switch: code audit (Dec 8)

Written by an Opus reviewer when the Fable design step failed (out of credits): what any switch plan must get right, with file:line evidence in the spore-qwen4 worktree (same as main 4d822c6 for these files). Not a plan.

Instead, I checked the code for what any switch plan must get right. Each item below is something to check the plan against, with file:line evidence and a fix. All lib/ paths are in the spore-qwen4 worktree, which is the same as main 4d822c6 for these files. The local-openai tests run: test/local-openai.test.mjs passes 14 of 14.

1. Qwen4 is not wired in at all. lib/narrtags.mjs:1927-1928 always builds `ollamaClientFactory`, and lib/local-openai.mjs:4 says "NOT wired into the server". config has no setting to choose the runtime: lib/config.mjs:153-165 has NARRATIVE_LOCAL_URL/MODEL/CTX/TIMEOUT_MS only. Its error text at :158 calls the model name "an Ollama model name".
   Fix: Opus adds NARRATIVE_LOCAL_API=ollama|openai (default ollama), plus client switches for lean, compact, trim=fields and sameNew. The `ids` switch is forced off, because it caused silent wrong filings (LOCAL-OPENAI-RUNTIME.md, last section). narrtags then picks the factory from that setting. Tests go in test/narrtags-local.test.mjs. Without this, pointing NARRATIVE_LOCAL_URL at :8090 sends Ollama /api/chat requests to llama-server; every one comes back 404 → model_not_found → a 30-minute pause (lib/narrtags.mjs:306, :1513).

2. One LocalRoute is shared by every local caller, and only the tagger was tested on Qwen4. The live server has POST_LINES_LOCAL=on and STORY_HEADERS_LOCAL=on (memory, server c142). They take `narrTags.localRoute` (index.mjs:235, :245). Themes / coinrows use `askLocal` (lib/coinrows.mjs:491, :576), and the topics re-ask uses it too (lib/narrtags.mjs:2213-2215). So one switch moves post lines, story headers, the theme Pick/Pair questions and topics to Qwen4 untested. Their "local" prompt variants were tuned for Gemma (lib/post-lines.mjs:1526, lib/story-headers.mjs:710, :724).
   Fix:
   - Before the switch, run scripts/local-text-probe.mjs (post lines and headers), a themes Pick/Pair replay and a topics replay on Qwen4.
   - Or set POST_LINES_LOCAL and STORY_HEADERS_LOCAL off for the switch, and accept that those then go to Claude or stop.
   - Or give the openai client per-caller options.

3. The client options are not safe for every schema.
   - compact (shortKeys) renames keys in every schema that has mappable names: post lines subject/happened/kind/keys, header keys, topics (lib/local-openai.mjs:96-98, :103-126; lib/post-lines.mjs:852-864; lib/story-headers.mjs:183-188). It also appends a legend that tells the model to use short keys.
   - exactCoins and trim also act on TOPICS_ONLY_SCHEMA, because it has coins[].n (lib/narrtags.mjs:853-855; lib/local-openai.mjs:251-261).
   - None of this was measured outside the tagger.
   Fix: apply lean, compact, trim and sameNew only to tagger requests, for example through a request flag set in narrtags buildRequest. Add tests that post-line, header, themes and topics requests go out unchanged.

4. Picture reads would break, because no mmproj is loaded. NARRATIVE_IMAGES=on is live, and careful reads send pictures (lib/narrtags.mjs:1871, :2722, :3320). toOpenAI turns each picture into an image_url part (lib/local-openai.mjs:69-76).
   - If llama-server rejects it with HTTP 400, picture_refused applies (lib/narrtags.mjs:1511, :3389-3393): coins are re-sent without pictures, and the refusal counter grows on every batch.
   - If it answers 5xx (likely, though I did not test this), that is server_error, not picRefused. The engine then pauses with backoff up to 15 minutes (lib/narrtags.mjs:303, :1513-1515) and careful reads stall.
   Fix: either set NARRATIVE_IMAGES=off together with the switch, which is a stated loss of picture reading, or download mmproj-F16 (0.9 GB, owner OK and disk check), test VRAM with it loaded, and test careful reads with pictures for accuracy first. Also add a test that an image request refused with a 5xx is not a permanent stall.

5. Assumptions baked in for Ollama:
   - toOllama's `keep_alive: -1` (lib/local-model.mjs:49-67) has no llama-server counterpart. That is fine, but llama-server holds about 11.2 GB for as long as it runs.
   - Ollama keeps Gemma loaded indefinitely (-1). Qwen4 cannot start until Gemma is unloaded, and stopping or unloading Ollama needs the owner's OK.
   - If Ollama is still running, anything that calls :11435 reloads Gemma onto the GPU and pushes Qwen4 over VRAM; LOCAL-OPENAI-RUNTIME.md reports a 10× slowdown when it overflows. That includes scripts/local-model-probe.mjs and local-text-probe.mjs defaults, and a rollback test.
   - Rollback needs the reverse: stop llama-server first. Gemma's first request must carry num_ctx 16384 (lib/local-model.mjs:66), or the memory note says it reloads slowly.
   Fix: write down the order and who approves each step: stop the tagger's local use, unload Gemma (owner OK), start llama-server, check /health and VRAM, then restart the server. Leave nothing else pointing at :11435.

6. The live checkout differs from the branch base. The live server runs C:\Dev\sporepad\spore with uncommitted changes in index.mjs, lib/coinrows.mjs, lib/themes.mjs, README and tests (the WAVE_THEMES work of another session). local-openai-runtime is based on 4d822c6.
   Fix: never check out the branch in the live tree or start the server from the worktree. Opus brings the wiring commit onto main without touching the uncommitted WAVE_THEMES files, checked with git status and a diff. Commit and push only when the owner says.

7. A runaway restart sequence:
   - The live server takes about 1.5-2.5 minutes to boot (memory).
   - Terminal tabs belong to sessions: check port 8793 and do not start a second server.
   - The tab must be stopped with Ctrl-C (stop_terminal_tab), not closed.
   - The switch itself is a config change plus a restart, so the owner must approve it.
   Fix: put the exact start command and env-file order from the memory note in the plan.
   Rollback:
   - Restore server.env: NARRATIVE_LOCAL_URL=http://127.0.0.1:11435, NARRATIVE_LOCAL_MODEL=gemma4:12b, API=ollama.
   - Stop llama-server, restart Ollama/Gemma, then restart the server.
   - Rows filed by Qwen4 stay stored with model "qwen4-35b-a3b" (lib/narrtags.mjs:1525-1526); decide whether they are kept or re-read.

8. Wrong filings, as opposed to unanswered coins:
   - The id-0 habit is handled only by the sameNew note; with it, 4 of 73 careful coins came back unanswered.
   - The `ids` enum must stay off.
   - About ±5 points of non-repeatable output (batching) means repeat runs differ.
   - The quorum's fast lane sends three requests at once (lib/local-model.mjs:16-18), and -np 1 queues them. At about 0.83 s/coin × 8 coins, three queued requests stay well under the 120 s timeout.
   - Only 73 coins were scored, a small sample.
   Fix: a shadow or limited period after the switch, with set measures: health narrTags.local p50Ms, failed and lastError; answerChecks; images.refused; unanswered and gave-up counts; a spot check of 50 Qwen4 filings against Claude careful reads. Also a stated rollback trigger, for example any wrong-filing rate above Gemma's baseline.

9. Context and size limits:
   - LocalRoute refuses requests over numCtx using estimateInputTokens on the original request (lib/local-model.mjs:156, lib/narrtags.mjs:998-1005).
   - toOpenAI adds the legend, the sameNew note and the trim note to the system text after that check (lib/local-openai.mjs:83-92), and the estimate does not count them.
   - The -c 16384 server budget therefore has to cover them. The margin is small but probably enough, because the estimate is deliberately high.
   - The openai client ignores numCtx (lib/local-openai.mjs:303).
   Fix: set NARRATIVE_LOCAL_CTX no higher than llama-server's -c, and add a test that a request near the limit fits after the additions.

10. Disk and VRAM:
    - Qwen4 uses about 11.2 GB of 12 GB VRAM, so a game or browser on the GPU slows it 2-10× (seen Dec 8).
    - C: free space must stay at least 15 GB for the DB and WAL (LOCAL-OPENAI-RUNTIME.md); downloading mmproj takes 0.9 GB.
    - llama-server is a separate process in a terminal tab that dies when the app restarts, like Ollama's tab.
    Fix: put the llama-server start recipe (C:\models\qwen4\start.sh) in its own named tab. Add a check at the start of each turn: curl :8090/health. If it is gone, LocalRoute fails as network or timeout, the engine pauses and retries, and nothing is filed wrongly. The plan should state that this is the failure mode.

11. Smaller items:
    - health snapshot `url` shows host:port 127.0.0.1:8090. Fine.
    - The local model name is cleaned to 60 characters (lib/narrtags.mjs:1525). Fine.
    - No code path compares the model name to "gemma"; only a comment and a default mention it (lib/local-model.mjs:15).

Already fine:
- A remote URL is still refused: the loopback check is in both config and the openai client (lib/local-openai.mjs:283-287).
- Failures are classified the same way as with Ollama (lib/local-openai.mjs:266-273).
- Thinking is off on the server (--reasoning off) and in every request (chat_template_kwargs), and leaked thinking is counted as malformed.
- Nothing is blocked for crude text: no filter was added.
