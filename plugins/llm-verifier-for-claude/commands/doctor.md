---
description: Diagnose the LLM verifier route — key source, endpoint, model, bundled criteria, optional live logprob probe.
argument-hint: "[--live]"
allowed-tools: Bash
disable-model-invocation: true
---

Run this command and present its output exactly:

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/doctor.mjs" "$ARGUMENTS" || true`

Rules:

- Never print or ask for the API key. The script reports only the credential source.
- `--live` makes one small verifier request and can incur a tiny API charge.
- `no-key` under clds: the session was probably not started with `clds`, or
  `ANTHROPIC_BASE_URL` does not point at `api.deepseek.com`. The script lists
  every source it checked; do not paste a key into chat.
- `live probe: failed — http-401` means the key is present but rejected; re-run
  the clds setup instead of editing plugin files.
- `live probe: failed — no-logprobs` means the endpoint or model does not serve
  token logprobs; the verifier cannot work there.
