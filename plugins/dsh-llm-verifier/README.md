# dsh-llm-verifier

A DeepSeek Harness bundle that brings
[LLM-as-a-Verifier](https://github.com/llm-as-a-verifier/llm-as-a-verifier) to
the agent as tools, plus a Settings page that shows what each run scored.

The method: instead of asking a judge model for one label, read its token-level
logprob distribution over a 20-letter grade scale (A–T) and take the expected
grade. That graded reward is what ranks near-identical candidates instead of
tie-breaking arbitrarily.

## What you get

| Surface | What it does |
|---|---|
| `verifier_select` tool | Best-of-N: ranks 2–12 candidates with the Probabilistic Pivot Tournament, `O(Nk)` pairwise verifications instead of `O(N²)` |
| `verifier_compare` tool | Fine-grained rewards in [0, 1] for one A/B pair |
| `verifier_track` tool | A progress curve over an agent trajectory; one verifier call covers every checkpoint |
| `llm-verifier` skill | Tells the agent when these calls are worth their tokens and how to write candidates |
| Settings → LLM verifier | Backend readiness and every run of this process: winner, per-candidate scores, cost |

## Install

From a DeepSeek Harness plugin source that lists this market, open
**Plugins → Discover** and install **LLM verifier**.

To install this checkout directly, use **Plugins → Add plugin** and choose
`plugins/dsh-llm-verifier`, or from the repository root:

```sh
dsh plugin --profile desktop add ./plugins/dsh-llm-verifier
```

The bundle is self-contained: it resolves only `node:*` built-ins at runtime.

## Prerequisite: a logprob-capable backend

The Harness LLM stream carries text and tool calls only, so this plugin calls
the backend directly.

- **DeepSeek** (default): set `DEEPSEEK_API_KEY` as a credential record
  (`~/.dsh/.env`) or in the environment that started the Harness. The default
  model `deepseek-flash` serves logprobs with reasoning.
- **Any OpenAI-compatible server that serves logprobs** (vLLM, SGLang): set
  `backend: openai` and `baseURL` in the row config.

Without a key the tools fail with a configuration error, and the Settings page
shows the key as unconfigured. Gemini/Vertex is not implemented in this port.

## Configuration

Every key is optional; the row patch in `cordis.patch.yml` shows the defaults.

| Key | Default | Meaning |
|---|---|---|
| `backend` | `deepseek` | `deepseek` adds thinking controls, `openai` sends a plain logprobs request |
| `model` | `deepseek-flash` | Verifier model |
| `baseURL` | DeepSeek API | Any OpenAI-compatible endpoint |
| `apiKeyRef` | `DEEPSEEK_API_KEY` | Credential name the key is read from |
| `reasoningEffort` | `high` | `off`, `low`, `high`, `max` (DeepSeek only) |
| `maxTokens` | `65536` | Output budget; reasoning shares it |
| `nEvaluations` | `2` | Default repeats per comparison |
| `pivots` | `2` | Default pivots |
| `concurrency` | `8` | Parallel verifier calls |

## Cost

One call scores one directed pair on one criterion for one repeat, and carries
both candidate texts. Five candidates with two pivots, two criteria and two
repeats is about 48 calls. `nEvaluations` is the cheapest dial.

## Layout

```
index.js          Host half: tools, skill registration, /api/llm-verifier/state
client.js         Client half: the Settings page
lib/scale.js      the 20-point letter scale, both directions
lib/prompts.js    criteria parsing + the exact upstream prompt text
lib/score.js      backend call, logprob decoding, token accounting
lib/ppt.js        Probabilistic Pivot Tournament
lib/verify.js     select / compare / track orchestration
criteria/         bundled checklists (swe_bench, terminal_bench, …)
skill/SKILL.md    agent-facing usage guidance
test/             parity tests against the Python reference + end-to-end tests
test/fixtures/    expected.json produced by the unmodified upstream implementation
```

## Tests

```bash
node --test 'test/*.test.mjs'
```

- `test/port.test.mjs` — the port must reproduce the reference Python
  implementation case for case. `test/fixtures/expected.json` is generated from
  the unmodified upstream package: score extraction, both prompt texts,
  Bradley-Terry, every tournament intermediate value, and progress decoding.
- `test/e2e.test.mjs` — the orchestration against a fake logprob backend: the
  winner, the slot-swapping repeat rule, cache reuse, partial-failure ties, and
  the failure when no score is readable.

This bundle is a port of MIT-licensed code; the bundled `criteria/*.md` files
come from the same upstream repository.
