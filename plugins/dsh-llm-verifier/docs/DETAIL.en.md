# LLM verifier

Adds three tools that score agent output with the
[LLM-as-a-Verifier](https://github.com/llm-as-a-verifier/llm-as-a-verifier)
fine-grained reward, plus a Settings page listing every run.

## Why this scores differently from an LLM judge

A judge collapses the model's answer into one label. This plugin reads the
model's **token-level logprob distribution** at the answer position instead:
the verifier is asked to grade on a 20-letter scale (A–T), and the reward is
the expectation of the grade under that distribution, averaged over criteria
and repeats. Two answers that a judge would call "both correct" therefore get
slightly different rewards, which is what lets the tool rank near-identical
candidates instead of tie-breaking arbitrarily.

## The tools

- **`verifier_select`** — best-of-N. Ranks candidates with the Probabilistic
  Pivot Tournament, which scores `N + 2k(N-k)` directed pairs instead of all
  `N(N-1)`: linear in `N` for a fixed number of pivots. Returns the winner, the
  full ranking, and a mean preference per candidate. Odd repeats swap the A/B
  slots so the verifier's positional bias cancels.
- **`verifier_compare`** — raw rewards in [0, 1] for one A/B pair. Use it to
  check whether a revision actually improved an answer. A single directed call
  does not cancel slot bias the way the tournament does.
- **`verifier_track`** — a progress curve for one trajectory. One verifier call
  scores every checkpoint ("would the agent's current state satisfy the
  grader?"), so cost does not grow with trajectory length. Scores are on a
  separate scale where A is no progress and T is verified completion.

A bundled skill teaches the agent when these calls are worth their tokens, what
to put in a candidate, and how to read a curve.

## Requirements

The backend must return token-level logprobs. The plugin does not use the
Harness LLM route, because that stream carries text and tool calls only.

- `DEEPSEEK_API_KEY` as a credential record, or in the environment that started
  the Harness. The default model is `deepseek-flash`, which serves logprobs and
  reasoning.
- An OpenAI-compatible server that serves logprobs (vLLM, SGLang) works too: set
  `backend: openai` and `baseURL`.
- Gemini through Vertex AI is **not** implemented in this port.

Without a key the tools fail with a configuration error rather than returning a
guess, and the Settings page shows the key as unconfigured.

## Configuration

Row keys under `config` in `cordis.patch.yml`. Every key is optional and falls
back to the default shown.

| Key | Default | Meaning |
|---|---|---|
| `backend` | `deepseek` | `deepseek` adds thinking controls; `openai` sends a plain logprobs request |
| `model` | `deepseek-flash` | Verifier model |
| `baseURL` | DeepSeek API | Any OpenAI-compatible endpoint |
| `apiKeyRef` | `DEEPSEEK_API_KEY` | Credential name to read the key from |
| `reasoningEffort` | `high` | `off`, `low`, `high` or `max` (DeepSeek only) |
| `maxTokens` | `65536` | Output budget; reasoning shares it, so too small a budget truncates before the score |
| `nEvaluations` | `2` | Repeats per comparison for `verifier_select`; the compare and track tools default to 1 |
| `pivots` | `2` | Default pivots for the tournament |
| `concurrency` | `8` | Parallel verifier calls |

## Cost

One call scores one directed pair on one criterion for one repeat, and carries
both candidate texts. `verifier_select` with 5 candidates, 2 pivots, 2 criteria
and 2 repeats is about 48 calls. `nEvaluations` is the cheapest dial; `pivots`
trades accuracy for cost on the top of the ranking. The Settings page reports
the calls, uncached input and output tokens of every run.

## Limitations

- Run history lives in memory: at most 20 runs, cleared when the Harness
  restarts. It is not a session record, so it is not replayed or exported.
- Scores are not cached between runs, so re-running the same comparison pays
  for it again.
- Images are not passed to the verifier, so multimodal scoring is unavailable.
- Scores are only as good as the criteria and the candidate text supplied. A
  candidate that reports success without showing output scores low, by design.
- The tournament samples; a gap below about 0.05 between neighbours is noise.

Ported from the upstream Python package (MIT). The scoring, prompt text and
tournament here are verified case for case against it.
