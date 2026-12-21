# Kimi orchestrator

This bundle splits planning and acceptance from implementation and checks. Kimi K3.1 Pro is the only user-facing orchestrator: it explores read-only and reviews evidence. There are two executor modes:

| Preset id | Display name | Executor route |
|---|---|---|
| `kimi-orchestrator` | Kimi orchestrator (DeepSeek Flash) | `deepseek-account / deepseek-flash` (DeepSeek V4.1 Flash) |
| `kimi-orchestrator-kimi` | Kimi orchestrator (K2.8 Preview) | `kimi-coding / kimi-for-coding` (Kimi K2.8 Preview) |

Both modes share the `kimi-orchestrator-executor` preset. The executor edits files, runs builds and tests in its own session, and returns a short evidence-backed report.

## How it works

For one implementation task:

1. Kimi uses its read-only tools to inspect the repository, resolve ambiguities, and form a plan.
2. Kimi calls `delegate_executor({ task })`. The brief contains the objective, relevant files, constraints, acceptance checks, and checks to run.
3. The plugin starts a local child through DSH's `ctx.subagents.startActivation()`:
   - `provider: spawn`;
   - `agentPreset: kimi-orchestrator-executor`;
   - `agentOptions` carries the fixed provider/model of the selected mode, for example `deepseek-account / deepseek-flash` or `kimi-coding / kimi-for-coding`;
   - `maxDepth: 0`, so it cannot delegate again;
   - `delivery: caller`, so the tool awaits and returns the result instead of using a parent completion notice.
4. The child finishes with a plain-text report. The tool keeps its `text` blocks, bounds the text to `maxReportChars`, and returns it as the tool result.
5. Kimi never receives the child's transcript, tool output, or reasoning—only the report and files it later reads itself. It accepts the result or asks for another scoped task.

Because `delegate_executor` does not return until the child settles, Kimi waits within one tool step and then decides its next step. It implements the hand-back loop in the spirit of Antigravity Orchestrator, but it is **not** that product's same-conversation model switching. The executor has its own context, session trajectory, and preset.

## Presets

### The two orchestrator presets: `kimi-orchestrator` and `kimi-orchestrator-kimi`

- Read files and images, search code/files, use web search/fetch, keep todos, ask the user.
- File writes, edits, patches, and Bash contributed by this preset are disabled.
- Exposes `delegate_executor`. There is no generic `subagent`, `subagent_fork`, or `workflow` inside the preset. The only difference between the orchestrator presets is this tool's `provider`/`model`: DeepSeek V4.1 Flash in the first, Kimi K2.8 Preview (`kimi-for-coding`) in the second.
- Its persona owns the final answer, requires evidence, and tells Kimi to stop retrying the same failure indefinitely.

### Kimi orchestrator executor

- Full file read/write/patch, search, Bash (PowerShell on Windows), and Jobs.
- No delegation tools and no way to ask the user. Missing design decisions must come back as a blocked report.
- Its persona requires a final report with these fields:

  ```
  Status: completed|blocked|failed
  Summary:
  Changed files:
  Checks:
  Evidence:
  Blockers / decisions:
  ```

The executor preset is visible in DSH's preset roster because it must be startable. For normal use, choose one of the two Kimi orchestrator modes.

## Configuration

Edit the `kimi-orchestrator` plugin row inside the selected orchestrator preset in `cordis.patch.yml`. The fields are the same; the two modes come with different `provider`/`model` values:

| Field | Default | Meaning |
|---|---|---|
| `provider` | DeepSeek mode `deepseek-account`; Kimi mode `kimi-coding` | Executor provider route; use `deepseek-official` for DeepSeek if that is the configured route |
| `model` | DeepSeek mode `deepseek-flash`; Kimi mode `kimi-for-coding` | Executor model ID. `kimi-for-coding` is Kimi K2.8 Preview in the Kimi Code docs |
| `reasoningEffort` | unset | Omit to use the route's adapter default; for example `low` can reduce mechanical-task latency |
| `agentPreset` | `kimi-orchestrator-executor` | Executor child preset |
| `toolName` | `delegate_executor` | Tool name Kimi sees |
| `maxReportChars` | `24000` | Maximum returned report characters; truncation is labeled |

The plugin uses provider routes and credentials already configured in DSH. It does not read, copy, or forward API keys. The Kimi executor mode uses the `kimi-coding` credential, while the DeepSeek executor mode uses the DeepSeek route credential; they are not mixed.

Selecting either orchestrator preset does not select the root model. For the intended split, choose Kimi K3.1 Pro (`k3.1-pro`) as the session model; each mode pins only its executor to `deepseek-flash` or `kimi-for-coding`.

In this profile, `llm-pi-ai` overrides `k3.1-pro` with `contextWindow: 262144`. K2.8 Preview's capacity comes from DSH's current model catalog and is not changed by that override.

## Failures and bounds

- Startup failures (missing route or preset, capacity reached) fail the tool call. There is no silent fallback to another model.
- A child's `blocked`, `error`, or other stop reason appears as the returned status. The child's `diagnostic`, when present, is shown too.
- A child that returns no text produces `(executor returned no text report)`.
- Reports longer than `maxReportChars` keep their prefix and a count of omitted characters. For full detail, the executor should write files and the orchestrator can read them.
- User cancellation and deadlines propagate through `exec.signal` to child startup and execution.
- The plugin does not retry. Kimi decides whether a failed attempt deserves one refined follow-up, avoiding retry multiplication in both layers.

## Permissions and safety

- The root planner cannot write files or run commands through tools contributed by this preset, not merely by prompt instruction. Tools from globally mounted Host plugins (terminal, CUA, Team, Timeline, and others) are still inherited; a strictly read-only setup needs additional restrictions or removing those global tools.
- The executor is a separate preset with implementation tools and no delegation, user-question tool, or orchestrator plugin within its own tool set.
- A child's permission scope is fixed when it starts and cannot be widened from inside. Approval-requiring operations fail in the child instead of prompting; the executor should report the limitation as blocked.
- The plugin registers a tool only. It does not append session events, persist private state, or modify Git trees or session files.
- It does not dispatch parallel writers. Concurrent executors editing one worktree conflict; use explicit worktrees or read-only parallel investigations when parallelism is needed.

## Difference from Antigravity Orchestrator

Antigravity's Orchestrator is a built-in model option: one agent, one conversation and trajectory, dynamic handoffs between a planner and an executor, with control returning when the executor is blocked. This plugin is an orchestrator–worker design: the root plans; an isolated worker executes and reports back.

The tradeoff is one child startup per delegation and a self-contained brief requirement, because the child does not inherit the root's unstated context. In return, tools and permissions are separated, worker context does not pollute the root conversation, and failures are easier to isolate. Measure quality, latency, and cost on this split before considering a same-session `agent.model.select()` state machine.

## Development

```sh
node --check index.js
node --test test/*.test.mjs
```

Offline tests cover defaults and invalid settings, the model-facing JSON schema, activation route/preset/options, `delivery: caller`, `maxDepth: 0`, blocking result handling, text extraction and truncation, empty reports, diagnostics, a missing caller, and startup failures.
