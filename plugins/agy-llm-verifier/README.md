# agy-llm-verifier

An Antigravity native plugin porting [llm-as-a-verifier](https://github.com/llm-as-a-verifier/llm-as-a-verifier) (adapted from `dsh-llm-verifier`) as a standalone, zero-dependency Node.js Stdio MCP server plus skill.

## Features

- **`verifier_select`**: Best-of-N candidate selection using fine-grained token-logprob rewards and Probabilistic Pivot Tournament ($O(Nk)$ pairwise comparisons).
- **`verifier_compare`**: Fine-grained pairwise A/B reward scoring in `[0, 1]`.
- **`verifier_track`**: Per-step progress curve scoring for an agent trajectory in one call per repeat.
- **Bundled Criteria**: Includes `swe_bench`, `terminal_bench`, `terminalbench4`, `medagentbench`, and `TEMPLATE.md`, plus custom Markdown criteria paths.
- **Zero Runtime Dependencies**: Plain ESM JavaScript using `node:*` built-ins only.

## Configuration

The MCP server resolves `DEEPSEEK_API_KEY` from:

1. The `DEEPSEEK_API_KEY` environment variable, or
2. `$DSH_HOME/.env` (default: `~/.dsh/.env`).

Optional environment / `.env` overrides:

- `LLM_VERIFIER_BACKEND` (default: `deepseek`; set `openai` for any OpenAI-compatible server that returns `logprobs`)
- `LLM_VERIFIER_BASE_URL` (default: `https://api.deepseek.com/v1`)
- `LLM_VERIFIER_MODEL` (default: `deepseek-flash`)
- `LLM_VERIFIER_REASONING_EFFORT` (default: `high`)
- `LLM_VERIFIER_CONCURRENCY` (default: `8`)

## Installation

Copy the plugin directory into Antigravity's global plugins folder:

```sh
cp -R plugins/agy-llm-verifier ~/.gemini/config/plugins/llm-verifier
```

Or install via the Antigravity CLI:

```sh
agy plugin install ./plugins/agy-llm-verifier
```

## Offline Tests

```sh
node --test plugins/agy-llm-verifier/test/*.test.mjs
```
