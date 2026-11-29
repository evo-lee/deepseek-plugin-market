# Using the verifier

`verifier_select`, `verifier_compare` and `verifier_track` score work by how
much probability a verifier model puts on each grade of a 20-point letter
scale. That makes the score graded rather than a single label, which is why it
can rank near-identical candidates instead of tie-breaking arbitrarily.

## When it is worth the tokens

- **Best-of-N**: you produced several plausible answers, patches or test
  strategies and must keep one. Pass all of them to `verifier_select`.
- **A/B after a revision**: you changed an answer and want evidence the change
  helped, not just that it looks better. Compare the two with
  `verifier_compare`.
- **A long trajectory in doubt**: you need to know whether an agent run was
  close to done, or where it went wrong. `verifier_track` returns a curve.

Do not call the verifier for a task with one defensible answer you can verify
directly by running the code, the tests, or the command.

## Writing the inputs

- **Problem**: paste the original task, including the constraints a correct
  result must satisfy. Your summary of the task is not the task.
- **Candidates**: include the evidence — the commands that ran, the output
  observed, the file contents that changed. A trajectory of claims scores low
  even when the work was right, because the verifier cannot see the work.
- **Criteria**: 2-4 narrow criteria beat one broad one; each is scored
  independently. Say where to look, what scores high, what scores low, and what
  to ignore. Reuse a checklist with `criteriaFile` (bundled: `swe_bench`,
  `terminal_bench`, `terminalbench4`, `medagentbench`) or point at a Markdown
  file with `## Criteria` and `### Name` headings.

## Reading the result

- `verifier_select` reports `winner` (0-based index), `ranking`, and a mean
  preference per candidate in [0, 1]. A gap below ~0.05 between neighbours is
  noise; prefer the candidate you can justify independently.
- `verifier_track` reports progress in [0, 1] after each checkpoint step, where
  0 is "nothing useful done" and 1 is "verified complete". A plateau at a low
  value is a wrong approach, not a slow one.

## Cost

One verifier call scores one directed pair on one criterion for one repeat, and
each call carries both candidate texts. `verifier_select` costs
`(N + 2*k*(N-k)) * criteria * nEvaluations` calls — for 5 candidates, 2 pivots,
2 criteria and 2 repeats that is 48 calls. Lower `nEvaluations` to 1 for a
cheap first pass, raise `pivots` when the leader is close.

## Prerequisite

The backend must return token-level logprobs. `DEEPSEEK_API_KEY` must be set as
a credential or in the environment; without it the tools fail with a
configuration error instead of returning a guess.
