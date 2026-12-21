# AGENTS.md

Instructions for AI coding agents working in this repository. Read this before
changing anything; the DSH facts below were learned by reading the installed
Harness source and cost real debugging time.

## What this repository is

Four things in one repo:

1. **A DSH plugin index** (`index.json`, DSH plugin-market `format: 1`) that
   makes DSH plugins installable from **Plugins → Discover**.
2. **The DSH plugin sources** it lists, under `plugins/<package-name>/`.
3. **A Claude Code marketplace** (`.claude-plugin/marketplace.json`) listing two
   plugins: `plugins/clds-english-buddy-for-claude/` (English coaching on clds
   and other clai launchers) and `plugins/llm-verifier-for-claude/` (a bundled stdio
   MCP server exposing the verifier tools). Neither is a DSH bundle and neither
   must appear in `index.json`.
4. **Antigravity native plugins**, `plugins/agy-english-buddy/` (`plugin.json`,
   `hooks.json`, Python stdlib scripts, `skills/`, offline `unittest` suite) and
   `plugins/agy-llm-verifier/` (`plugin.json`, `mcp_config.json`, zero-dep ESM
   stdio MCP server `mcp_server.mjs`, `lib/`, `criteria/`, `skills/`, offline
   `node:test` suite). Neither is a DSH bundle and neither must have
   `dsh.bundle.patch` or appear in `index.json`.

The DSH index is generated from the DSH sources. It is never hand-edited.

```
index.json                    generated; do not edit by hand
scripts/build-index.mjs       the only writer of index.json; skips non-DSH plugins
plugins/<name>/               DSH bundles, Claude Code plugins, or the Antigravity plugins
.claude-plugin/marketplace.json  Claude Code marketplace for clds
docs/PUBLISHING.md            release steps
```

## Commands

```sh
npm test                   # all plugin test suites, offline, no credentials
npm run index              # regenerate index.json from DSH plugins (needs a git remote)
node plugins/dsh-english-buddy/test/coach.test.mjs   # one DSH suite
node --test plugins/clds-english-buddy-for-claude/test/*.test.mjs  # Claude Code suite
node --test plugins/llm-verifier-for-claude/test/*.test.mjs             # Claude Code MCP suite
claude plugin validate plugins/llm-verifier-for-claude                  # manifest + .mcp.json
```

There is no build step and no runtime dependency. Everything is plain ESM
JavaScript executed directly by the Harness; `node --check <file>` is the syntax
gate.

## Non-negotiable rules

1. **`index.json` is generated.** Change `scripts/build-index.mjs` or the plugin
   manifests, then regenerate. A hand-edited index will be overwritten and a
   stale one will install the wrong commit.
2. **Every DSH plugin stays installable on its own**, by directory (`dsh plugin
   add ./plugins/<name>`) and by git path
   (`<repo>#<commit>&path:plugins/<name>`). Never add a reference from a plugin
   to a sibling directory. The Claude Code plugin installs through
   `.claude-plugin/marketplace.json` instead.
3. **No runtime dependencies, no `@deepseek-ai/*` imports.** See the resolution
   note below; both are load-bearing. The Claude Code plugin uses only `node:*`.
4. **Every user-visible DSH plugin carries `locale/{zh,en}.json`,
   `docs/DETAIL.md`, `docs/DETAIL.en.md`, and `icon.svg`.** The index and the
   Plugins page are incomplete without them; the build script inlines the icon
   from that file. The Claude Code plugin uses `.claude-plugin/plugin.json` and
   a README instead.
5. **Failures are handled, never swallowed.** A plugin that degrades must record
   a stable failure code through its reporter and expose it (status route,
   tooltip, command). `catch {}` with no reporting is a review blocker.
6. **Tests are offline.** No network, no credentials, no reliance on the local
   machine's state. Stub the Harness services; assert on observable output.

## DSH facts that are easy to get wrong

### Package resolution inside a profile

A profile-installed bundle lives in `~/.dsh/profiles/<profile>/node_modules/`,
which is **not** under the DSH installation. `import '@deepseek-ai/dsh-llm'`
from a profile bundle therefore fails to resolve. Write Host code against
`node:*` only, and reach Harness behavior through `ctx` services:

- message identity: `{ ...message, content }`; ids are `randomUUID()`
- stream assembly: `block-end` already carries the assembled block
- deadlines: `AbortSignal.timeout()` / `AbortSignal.any()`
- config validation: hand-written, throwing a `TypeError` that names the key

Installing a duplicate copy of a Harness package into the profile works but
creates a second module instance; do not do it.

### Tool parameter schemas

In 0.3.0-rc.4, a raw `ctx.tools.register()` definition's `parameters` is sent as
the function tool's JSON Schema. It must have top-level `type: 'object'`, a
`properties` map, and a `required` **array** at each object level. Do not use
the older descriptor-map form or put `required: true` inside a property:
DeepSeek tolerated it, but Kimi's OpenAI-compatible endpoint rejects the whole
request with `tools.function.parameters.type is required and must be "object"`.
`dsh-llm-verifier` was fixed for this and now has an offline schema regression
test. `output.schema` follows the more usual JSON Schema shape, so keep it
valid JSON Schema too.

### Rewriting a prompt before the model sees it

`agent/pre-step` is the only pre-request rewrite point.

```js
ctx.on('agent/pre-step', async (payload, next) => {
  const decision = await next()                     // always call this first
  if (decision.kind !== 'enter') return decision
  return { ...decision, messages: rewritten }       // spread: keeps other fields
})
```

- The **entered batch is what the log records** as `user/message`. Replacing the
  text mutates history; there is no built-in "original + corrected" pair. Keep
  the original yourself if you need it.
- `source.kind === 'user'` means "a real composer submission" — but **subagent
  prompts are submitted with `source.kind === 'user'` too**. Gate top-level
  sessions on `agent.session.header.origin !== 'subagent'` and
  `(header.delegationDepth ?? 0) === 0`.
- A listener that fails must return the decision it was given. Never reject a
  step because coaching failed.

### Auxiliary model calls

Use the routes the user already configured; never require a second credential.

```js
const prepared = await ctx.llm.prepareCall(
  { provider, model, reasoningEffort: 'off', maxTokens }, signal)
if (prepared.config.reasoningEffort !== 'off') return   // route cannot disable thinking
for await (const chunk of prepared.stream({
  ...prepared.config, system, messages: [{ role: 'user', content: [{ type: 'text', text }] }], signal,
})) { /* text-delta, block-end, finish */ }
```

- `finish.reason.kind` must be `stop`; everything else is a failed call.
- `tool-call-delta` / `reasoning-delta` mean the model ignored the output
  contract; discard the response.
- Probe providers with `listProviders()` and `listModels(provider)`; for DeepSeek
  Flash the candidate routes are `deepseek-account` then `deepseek-official`.

### Commands, routes, slots

- Command names must match `^[a-z][a-z0-9_-]*$`. **No colons** — `english-buddy-today`,
  not `english-buddy:today`.
- A Host route is registered on the connection service:
  `connection.fetch.register({ path, methods, requestBody: 'buffered', fetch })`.
  Routes under `/api` are owner-authenticated: a bare `curl` gets `401`, which is
  **not** evidence the route is missing.
- A Client entry is `window.__ModuleLoader__.load({ id, factory(require) {...} })`
  exporting `{ inject, apply(ctx) }`. Register into `conversation.composer.dock`
  with `ctx.slots.inject(...)`, style with `--dsw-alias-*` tokens, and keep
  `onMouseDown: event => event.preventDefault()` so the composer keeps focus.
- A Client bundle change needs a page refresh; a Host change needs the plugin row
  reloaded (disable → enable) or a restart.

### Persistence and diagnostics

- Session logs are not for plugin-owned data. Do not append new event types.
  `ctx.storageDomain` requires a zod-shaped `DomainSpec`; for small plugin state a
  JSONL file under `$DSH_HOME/<plugin>/` is simpler and has no import cost.
- Resolve the Harness home as `$DSH_HOME` → `~/.dsh`; never hard-code a path.
- Log through `ctx.logger('name')` (`debug|info|warn|error`) and keep a bounded
  record for the status route. A silent `catch` is a bug.

### The clds Claude Code plugin

`plugins/clds-english-buddy-for-claude/` is intentionally Claude Code format,
not DSH: `.claude-plugin/plugin.json`, `hooks/hooks.json`, commands, skills,
plain ESM scripts, and offline tests. Facts that cost debugging time:

- clds runs with `CLAUDE_CONFIG_DIR=~/.claude-deepseek`,
  `ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic`, and
  `ANTHROPIC_AUTH_TOKEN=$DEEPSEEK_API_KEY`. It **unsets** `ANTHROPIC_API_KEY`.
  A hook that only reads the API key reports "no credentials" and never coaches.
- clkc (Kimi Code) runs with `CLAUDE_CONFIG_DIR=~/.claude-kimi-code`,
  `ANTHROPIC_BASE_URL=https://api.kimi.com/coding/`, and
  `ANTHROPIC_API_KEY=$KIMI_CODE_API_KEY` (x-api-key). Kimi K3/K3.1 Pro reject
  `thinking: disabled`; omit the field, send `output_config.effort=low`, use a
  >=4096 `max_tokens` floor, and allow ~30s. clki (Moonshot) is the same shape
  but uses `ANTHROPIC_AUTH_TOKEN` and does not accept the effort field.
- Never read the macOS keychain on a non-Anthropic endpoint. That would send an
  Anthropic OAuth token to DeepSeek. Never send a DeepSeek key to Kimi either.
- `UserPromptSubmit` cannot replace the prompt. Emit
  `hookSpecificOutput.additionalContext` and `systemMessage`; the model sees the
  typed text plus the corrected reading.
- `/review` is a host-model command (Read/AskUserQuestion), not a coaching
  endpoint call. `today` renders deterministic Lessons of the Day.
- Slash commands can inject script output with an inline `!` command or a
  fenced ```` ```! ```` block. Use that for reports and diagnostics; do not ask
  the model to recompute JSONL statistics.
- `build-index.mjs` requires `dsh.bundle.patch`, so this plugin is skipped by the
  DSH index. Do not add that field to it.

### The Claude Code LLM verifier plugin

`plugins/llm-verifier-for-claude/` is the Claude Code port of
`dsh-llm-verifier`. Claude Code has no Host tool registry, so the three tools
are a bundled stdio MCP server. Facts that cost debugging time:

- `.mcp.json` at the plugin root (next to `.claude-plugin/`) is the loader:
  `{"mcpServers": {"llm-verifier": {"type": "stdio", "command": "node",
  "args": ["${CLAUDE_PLUGIN_ROOT}/mcp_server.mjs"]}}}`. `${CLAUDE_PLUGIN_ROOT}`
  is substituted in `command`, `args`, and `env`.
- Enabling the plugin starts the server automatically. There is **no per-server
  approval prompt** for plugin servers; the trust gate is the plugin install
  prompt. Tool names become
  `mcp__plugin_<plugin>_<server>__<tool>` and the server appears in `/mcp` as
  `plugin:<plugin>:<server>`.
- stdout is JSON-RPC only. Anything else on stdout looks like a crash.
- Claude Code **rejects plugin names starting with `claude-`, `anthropic-`,
  `anthropics-`, `cc-plugin-`** (or exactly `claude`, `claude-code`, …). That is
  why this plugin is `llm-verifier-for-claude`, matching
  `clds-english-buddy-for-claude`; both still get a softer "reads as one of
  Anthropic's own" warning from `claude plugin validate`. The listing icon must
  be a square PNG (512–2048 px) at `.claude-plugin/icon.png`; SVG is rejected.
- Claude Code's own env does not leak a usable DeepSeek key: clds exports
  `ANTHROPIC_AUTH_TOKEN`, not `DEEPSEEK_API_KEY`. `key-sources.mjs` accepts
  `ANTHROPIC_AUTH_TOKEN` **only** when `ANTHROPIC_BASE_URL` is
  `api.deepseek.com`; clkc/clki endpoints fail that gate on purpose. It also
  reads clai's `~/.config/claude-driven-ai-providers/deepseek-api-key`, then
  `$DSH_HOME/.env`. Never log the key; the doctor reports the source name only.
- The optional `deepseek_api_key` `userConfig` maps to a **separate**
  `LLM_VERIFIER_USER_KEY` in `.mcp.json`, never to `DEEPSEEK_API_KEY`: an env
  entry there would clobber an exported key when the config is unset. An unset
  value can arrive as a literal `${user_config.…}` string, so `isUsableSecret`
  rejects `${...}` and falls through to the next source.
- Local loop: `claude --plugin-dir ./plugins/llm-verifier-for-claude plugin details
  llm-verifier-for-claude`, `claude plugin validate <dir>`, then `/reload-plugins`
  in a session. Tests drive `mcp_server.mjs` over stdin with a stub logprob
  server; they must keep `HOME`/`XDG_CONFIG_HOME`/`DSH_HOME` pointed at a temp
  dir so a developer's real key can never be read.
- `build-index.mjs` skips it because `package.json` has no `dsh.bundle.patch`.
  Do not add a `dsh` field or a `locale/`, `icon.svg`, Settings UI, or client
  half to it.

### Never port a Claude Code plugin verbatim into DSH

Claude Code's `.claude-plugin` format, `UserPromptSubmit` hooks, slash commands
and agents have no DSH equivalent to load. DSH bundles are npm/git packages with
`dsh.bundle.patch`; the equivalents are `agent/pre-step`, `ctx.commands`,
skills, and agent presets. Port behavior, not files. The reverse is also true:
do not turn the clds plugin into a DSH bundle.

## Adding a DSH plugin

1. `plugins/<package-name>/` with `package.json` (`name` matching the directory,
   `type: "module"`, `dsh.bundle.patch`, optional `dsh.client`), `cordis.patch.yml`
   inserting one row, `locale/{zh,en}.json`, `docs/DETAIL{,.en}.md`, `icon.svg`,
   a `README.md`, and `test/`.
2. Add the package name to `ORDER` and `CATEGORY` in `scripts/build-index.mjs`.
3. `npm test`, then `npm run index`.
4. Install it locally and verify the behavior, not just the install result.

## Adding a Claude Code plugin

1. `plugins/<name>/` with `.claude-plugin/plugin.json`, `package.json`
   (`type: "module"`, no `dsh` field), `hooks/hooks.json`, commands/skills,
   scripts, README, and offline tests.
2. Add it to `.claude-plugin/marketplace.json`.
3. `node --test plugins/<name>/test/*.test.mjs`, then install into
   `~/.claude-deepseek` and verify the hook output and doctor report.

## Publishing

See `docs/PUBLISHING.md`. After pushing: `npm run index`, commit `index.json`,
push. A committed index must name the pushed commit — regenerating after a push
is not optional.
