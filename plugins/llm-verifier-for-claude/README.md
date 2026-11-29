# llm-verifier-for-claude

把 [LLM-as-a-Verifier](https://github.com/llm-as-a-verifier/llm-as-a-verifier)
带进 Claude Code：插件自带一个零依赖的 stdio MCP server，模型可以直接调用
`verifier_select` / `verifier_compare` / `verifier_track`，用一个 20 级字母
（A–T）上的 token logprob 期望值给输出打分。

这就是本仓库里 `dsh-llm-verifier` 的 Claude Code 版本。DSH 版的 Host 工具注册表和
Settings 页面在 Claude Code 里没有对应物，所以这里的等价物是：

| DSH 版 | Claude Code 版 |
|---|---|
| `ctx.tools.register` 三个工具 | `.mcp.json` 启动的 stdio MCP server，同一套 `lib/` |
| Settings → LLM verifier 页面 | `/llm-verifier-for-claude:doctor` 诊断命令 |
| `llm-verifier` skill | `skills/llm-verifier/SKILL.md`，工具名换成 MCP 全名 |
| 行配置（`cordis.patch.yml`） | 环境变量与 `/plugin configure` |

算法、prompt 和 criteria 文件与 `dsh-llm-verifier`、`agy-llm-verifier` 中的
副本逐字节一致。

## 提供的工具

| 工具 | 作用 |
|---|---|
| `verifier_select` | Best-of-N：用 Probabilistic Pivot Tournament 给 2–12 个候选排名，`O(Nk)` 次成对验证 |
| `verifier_compare` | 给一对 A/B 候选打分，返回两个 `[0, 1]` 的细粒度奖励 |
| `verifier_track` | 给一条 Agent 轨迹的每个检查点打进度分；一次调用覆盖所有检查点 |

Claude Code 里的完整工具名是
`mcp__plugin_llm-verifier-for-claude_llm-verifier__verifier_select` 等，server 在
`/mcp` 中显示为 `plugin:llm-verifier-for-claude:llm-verifier`。

## 安装

先把本仓库作为本地 marketplace 加进对应的 clai profile（已加过则跳过），然后：

```sh
claude plugin marketplace add "$PWD"
claude plugin install llm-verifier-for-claude@litang-deepseek-plugin-market
# clds 用户把上面的 claude 换成 clds，或用 CLAUDE_CONFIG_DIR=~/.claude-deepseek
```

只想试一次，不安装：

```sh
claude --plugin-dir ./plugins/llm-verifier-for-claude
```

启用插件后 Claude Code 会自动启动 MCP server；没有单独的 server 信任弹窗，
安装时的插件级信任提示就是那道关。之后 `/mcp` 里可以单独关掉它。

## 凭据：默认复用 clds 的 DeepSeek key

后端必须返回 token-level logprobs，所以插件直接调用 DeepSeek（或任何提供
logprobs 的 OpenAI 兼容服务），不经过 Claude Code 的模型路由。

密钥按以下顺序解析，**只报告来源，不打印或记录密钥本身**：

| 顺序 | 来源 | 说明 |
|---|---|---|
| 1 | `/plugin configure` 里的 `deepseek_api_key` | 可选敏感字段；经 `.mcp.json` 映射为 `LLM_VERIFIER_USER_KEY`，不会覆盖已有的 `DEEPSEEK_API_KEY` |
| 2 | `$LLM_VERIFIER_API_KEY_REF` 指定的变量 | 默认就是 `DEEPSEEK_API_KEY` |
| 3 | `$DEEPSEEK_API_KEY` | 环境变量 |
| 4 | `~/.config/claude-driven-ai-providers/deepseek-api-key` | clai/clds 实际存 key 的文件 |
| 5 | `$ANTHROPIC_AUTH_TOKEN` | **仅当** `ANTHROPIC_BASE_URL` 的 host 是 `api.deepseek.com` |
| 6 | `$DSH_HOME/.env` 或 `~/.dsh/.env` | 已经在用 DSH 的人不用再配 |

第 5 条是关键：clds 启动 Claude Code 时设置
`ANTHROPIC_AUTH_TOKEN=$DEEPSEEK_API_KEY` 和
`ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic`，所以 clds 会话零配置
即可用。clkc/clki 的同一个变量装的是 Kimi/Moonshot key，host 检查会拒绝它——
不会把 Kimi key 发给 DeepSeek，也不会把 DeepSeek key 发给 Kimi。端点不是
DeepSeek 时，工具会明确报 `missing-api-key`，而不是猜一个分数。

`$DSH_HOME/.env`（默认 `~/.dsh/.env`）只读不写；插件不会修改它。

## 配置

| 变量 | 默认 | 含义 |
|---|---|---|
| `LLM_VERIFIER_BACKEND` | `deepseek` | `deepseek` 带 thinking 控制；`openai` 发普通 logprobs 请求 |
| `LLM_VERIFIER_BASE_URL` | DeepSeek API | 任意 OpenAI 兼容端点 |
| `LLM_VERIFIER_MODEL` | `deepseek-flash` | 验证模型 |
| `LLM_VERIFIER_API_KEY_REF` | `DEEPSEEK_API_KEY` | 从哪个变量名取 key |
| `LLM_VERIFIER_REASONING_EFFORT` | `high` | `off` / `low` / `medium` / `high` / `max` |
| `LLM_VERIFIER_MAX_TOKENS` | `65536`（DeepSeek） | 输出预算，reasoning 也占 |
| `LLM_VERIFIER_CONCURRENCY` | `8` | 并行验证调用数 |

这些变量同样可以先放在 `~/.dsh/.env`。

## 成本

一次调用 = 一个候选对 × 一个判据 × 一次重复，且两边全文都进 prompt。
5 个候选、2 pivots、2 判据、2 重复约 48 次调用。`nEvaluations` 是最便宜的
旋钮；`pivots` 只在头部候选很接近时才调高。

`verifier_select` 在候选多、判据多时可能跑很久，超过 MCP 工具默认超时；
先用 `nEvaluations: 1`、`reasoningEffort: "low"` 做一次便宜的通跑。

## 诊断

```sh
node scripts/doctor.mjs          # 来源、端点、模型、criteria 是否存在
node scripts/doctor.mjs --live   # 额外发一个小请求，确认真的返回 logprobs
```

在 Claude Code 里对应 `/llm-verifier-for-claude:doctor`，加 `--live` 同上。
脚本永远只显示来源名；`no-key` 时列出它查过的每个位置。

## 安全

- MCP server 以当前用户身份运行，**在 Claude Code 沙箱之外**；它只做 HTTP
  请求和读本地 key 文件，不写文件、不执行命令。
- 密钥不进入日志、不进入工具返回值、不写进 `verifier_*` 的输出。
- `network.hosts` 只是声明（Claude Code 文档明确它不拦截流量），真正的网络
  控制由用户侧的 permission / sandbox 设置负责。
- 不要把这个插件指向非 DeepSeek 的 Anthropic 端点后仍期待它复用
  `ANTHROPIC_AUTH_TOKEN`：host 检查会拒绝。

## 目录

```
.claude-plugin/plugin.json  插件清单（可选 userConfig）
.mcp.json                   stdio server：${CLAUDE_PLUGIN_ROOT}/mcp_server.mjs
mcp_server.mjs              JSON-RPC over stdin/stdout
backend-options.mjs         环境变量 + .env + 密钥来源解析
key-sources.mjs             密钥来源顺序与 DeepSeek host 门禁
lib/                        与 DSH/Antigravity 版逐字节一致的算法实现
criteria/                   内置判据清单
skills/llm-verifier/        何时调用、怎么组织输入
commands/doctor.md          /llm-verifier-for-claude:doctor
scripts/doctor.mjs          诊断脚本
test/                       离线测试
```

## 测试

```sh
node --test 'test/*.test.mjs'
claude plugin validate .
claude --plugin-dir . plugin details llm-verifier-for-claude
```

测试全部离线：用一个本地 stub 返回构造好的 logprob，不读真实 key、不发网络请求。
覆盖 initialize/tools、三个工具的完整调用、`~/.dsh/.env` 回退、clai key 文件、
clds 的 `ANTHROPIC_AUTH_TOKEN` 接受与 Kimi 端点的拒绝、以及未展开的
`${user_config.*}` 模板被忽略。

## 许可

算法与 criteria 移植自 MIT 许可的
[llm-as-a-verifier](https://github.com/llm-as-a-verifier/llm-as-a-verifier)，
见 `LICENSE`。
