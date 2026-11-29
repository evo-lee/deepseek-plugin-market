---
name: llm-verifier
description: Rank candidate answers or score an agent trajectory's progress with LLM-as-a-Verifier fine-grained logprob rewards (verifier_select, verifier_compare, verifier_track). Use when several plausible solutions compete, after revising an answer, or when a long agent run needs a progress check; not for a single answer you can verify directly by running tests or commands.
---

# Using the LLM Verifier

The plugin's MCP server provides three tools — `verifier_select`,
`verifier_compare`, and `verifier_track` — that score work by how much
probability mass a verifier model assigns to each grade of a 20-point letter
scale (A–T). Because the score is an expectation over token logprobs rather than
a single discrete label, it can rank near-identical candidates instead of
tie-breaking arbitrarily.

In Claude Code the tool names are:

| Short name | Full MCP tool name |
|---|---|
| `verifier_select` | `mcp__plugin_llm-verifier-for-claude_llm-verifier__verifier_select` |
| `verifier_compare` | `mcp__plugin_llm-verifier-for-claude_llm-verifier__verifier_compare` |
| `verifier_track` | `mcp__plugin_llm-verifier-for-claude_llm-verifier__verifier_track` |

## When it is worth the tokens

- **Best-of-N (`verifier_select`)**: you produced several plausible answers,
  patches, or test strategies (for example via parallel subagents) and must keep
  one. Pass all of them to `verifier_select`.
- **A/B after a revision (`verifier_compare`)**: you changed an answer or patch
  and want evidence that the revision helped, not just that it looks better.
- **A long trajectory in doubt (`verifier_track`)**: you need to know whether an
  agent run was close to done, or at which step it went off track.

Do **not** call the verifier for a task with one defensible answer you can
verify directly by running the code, tests, or command.

## Writing the inputs

- **Problem**: paste the original task, including every constraint a correct
  result must satisfy. A compressed summary of the task is not the task.
- **Candidates**: include the evidence — the commands that ran, the observed
  output, and the file diffs/contents that changed. A trajectory of claims
  scores low even when the work was right, because the verifier cannot see
  unshown work.
- **Criteria**: 2–4 narrow criteria beat one broad one; each is scored
  independently. Say where to look, what scores high, what scores low, and what
  to ignore. Reuse a bundled checklist via `criteriaFile` (`swe_bench`,
  `terminal_bench`, `terminalbench4`, `medagentbench`) or pass a Markdown file
  path with `## Criteria` and `### Name` headings. Relative paths resolve
  against the working directory, or pass `cwd`.

## Reading the result

- `verifier_select` reports `winner` (0-based index), `ranking`, and a mean
  preference per candidate in `[0, 1]`. A gap below ~0.05 between neighbours is
  noise; prefer the candidate you can justify independently.
- `verifier_track` reports progress in `[0, 1]` after each checkpoint step,
  where `0` is "nothing useful done" and `1` is "verified complete". A plateau
  at a low value indicates a wrong approach rather than slow progress.

## Cost

One verifier call scores one directed pair on one criterion for one repeat, and
each call carries both candidate texts. `verifier_select` costs
`(N + 2*k*(N-k)) * criteria * nEvaluations` calls — for 5 candidates, 2 pivots,
2 criteria, and 2 repeats that is 48 calls. Lower `nEvaluations` to `1` for a
cheap first pass; raise `pivots` only when top candidates are close. Long
`verifier_select` runs and high reasoning effort can exceed the default MCP tool
timeout; lower `nEvaluations` or pass `reasoningEffort: "low"` when that
happens.

## Prerequisite

The backend must return token-level logprobs. The MCP server resolves the key
from, in order:

1. the plugin's optional `deepseek_api_key` config (`/plugin configure`, mapped
   to `LLM_VERIFIER_USER_KEY`);
2. the variable named by `LLM_VERIFIER_API_KEY_REF` (normally
   `DEEPSEEK_API_KEY`);
3. `~/.config/claude-driven-ai-providers/deepseek-api-key` (clai/clds);
4. `ANTHROPIC_AUTH_TOKEN`, **only** when `ANTHROPIC_BASE_URL` points at
   `api.deepseek.com` — so a clds session needs no extra configuration, while a
   Kimi session refuses the token instead of sending it to DeepSeek;
5. `$DSH_HOME/.env` (or `~/.dsh/.env`).

`LLM_VERIFIER_BACKEND`, `LLM_VERIFIER_BASE_URL`, `LLM_VERIFIER_MODEL`,
`LLM_VERIFIER_REASONING_EFFORT`, and `LLM_VERIFIER_CONCURRENCY` override the
backend from the same environment sources. Without a usable key the tools return
a clear configuration error instead of a guessed score; run
`/llm-verifier-for-claude:doctor` to see which source was checked.
