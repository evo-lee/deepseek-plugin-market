# deepseek-plugin-market

一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件市场，同时收纳给 **clai 系列启动器**（clds/DeepSeek、clkc/Kimi Code、clki/Kimi 等）使用的 Claude Code 插件：

- 仓库根是 DSH 的 **插件索引**（`index.json`，`format: 1`）；在 DSH 里打开 **Plugins → Discover → Add index source**，填入发布后的 `index.json` 地址即可浏览与安装。
- 根目录的 `.claude-plugin/marketplace.json` 是 Claude Code marketplace；任意 clai profile（clds、clkc、clki……）都可以本地添加本仓库并安装英文教练与 LLM 验证器。

## 收录的插件

| 插件 | 格式 | 作用 |
|---|---|---|
| [`dsh-english-buddy`](plugins/dsh-english-buddy/) | DSH | 在模型看到之前把 prompt 纠错或改写成英文（中文→英文、`::` 重写、`;;` 原样放行），输入框下方显示今天改了什么，`/english-buddy-today` 出日报 |
| [`dsh-deepseek-meter`](plugins/dsh-deepseek-meter/) | DSH | 输入框下方显示 DeepSeek 账户余额与今日 token 用量，悬停看明细，点击刷新 |
| [`dsh-llm-verifier`](plugins/dsh-llm-verifier/) | DSH | 用 LLM-as-a-Verifier 的 token logprob 细粒度奖励给候选答案排名（`verifier_select`）、对比 A/B（`verifier_compare`）、给 Agent 轨迹打进度曲线（`verifier_track`）；设置页列出每次运行。需要支持 logprob 的后端（默认 DeepSeek） |
| [`dsh-kimi-orchestrator`](plugins/dsh-kimi-orchestrator/) | DSH | Kimi K3.1 Pro 只读规划、委派和验收；执行器可选 DeepSeek V4.1 Flash 或 Kimi K2.8 Preview，在独立子代理里改代码、跑检查，再通过阻塞式 `delegate_executor` 工具交回报告 |
| [`clds-english-buddy-for-claude`](plugins/clds-english-buddy-for-claude/) | Claude Code | 在 clds/DeepSeek、clkc/Kimi Code、clki/Kimi 等 clai 启动器下纠错、翻译、`::` 精炼；复用当前 provider 的 Anthropic 兼容端点，不需要第二个 key；报表由脚本算，模型只展示 |
| [`llm-verifier-for-claude`](plugins/llm-verifier-for-claude/) | Claude Code | LLM-as-a-Verifier 的 Claude Code 版：自带 stdio MCP server，模型可直接调 `verifier_select` / `verifier_compare` / `verifier_track`；clds 会话零配置复用 DeepSeek key，clkc/clki 端点会拒绝该 token；`/llm-verifier-for-claude:doctor` 诊断 |
| [`agy-english-buddy`](plugins/agy-english-buddy/) | Antigravity | Antigravity 原生插件：通过 `PreInvocation` Hook 复用 `gemini-4-hydrogen-low` 模型，实现英文纠错、中译英（`The user said:` 可见展示并转发给主 Agent）、错误率统计与全部 7 个工作流 |
| [`agy-llm-verifier`](plugins/agy-llm-verifier/) | Antigravity | Antigravity 原生插件：零依赖 Node.js Stdio MCP 服务 + Skill，提供 `verifier_select` / `verifier_compare` / `verifier_track` 细粒度 logprob 奖励打分，自动从环境变量或 `~/.dsh/.env` 读取 `DEEPSEEK_API_KEY` |

DSH、Claude Code 以及 `agy-llm-verifier` 都是纯 JS、零运行时依赖；`agy-english-buddy` 仅用 Python 标准库 + `agy` CLI。

> `plugins/` 下同时收纳 DSH、Claude Code 和 Antigravity 插件。`scripts/build-index.mjs` 只索引带 `dsh.bundle.patch` 的目录；非 DSH 插件不会出现在 DSH 的 Discover 里。

## 目录结构

```
.
├── index.json                  # DSH 插件索引（脚本生成，勿手改）
├── .claude-plugin/marketplace.json  # Claude Code marketplace（clds 插件）
├── scripts/build-index.mjs     # 从带 dsh.bundle.patch 的插件生成索引
├── plugins/
│   ├── dsh-english-buddy/      # DSH 插件，自带 README / docs / locale / icon / test
│   ├── dsh-deepseek-meter/     # DSH 插件
│   ├── dsh-llm-verifier/       # DSH 插件（LLM-as-a-Verifier 排名 / 进度打分）
│   ├── dsh-kimi-orchestrator/  # DSH 插件（Kimi 规划，DeepSeek Flash 执行）
│   ├── clds-english-buddy-for-claude/  # Claude Code 插件（clds/clkc/clki），不进 DSH 索引
│   ├── llm-verifier-for-claude/    # Claude Code 插件（Stdio MCP + Skill），不进 DSH 索引
│   ├── agy-english-buddy/      # Antigravity 原生插件（PreInvocation + Skill），不进 DSH 索引
│   └── agy-llm-verifier/       # Antigravity 原生插件（Stdio MCP + Skill），不进 DSH 索引
├── docs/PUBLISHING.md          # 发到 GitHub 的步骤
├── AGENTS.md                   # 给 AI 编码代理的仓库约定与 DSH 事实
└── package.json                # 只有脚本入口，无依赖
```

## 本地安装

插件可以直接从本仓库目录装进某个 profile：

```sh
dsh plugin --profile desktop add ./plugins/dsh-english-buddy
dsh plugin --profile desktop add ./plugins/dsh-deepseek-meter
dsh plugin --profile desktop add ./plugins/dsh-llm-verifier
dsh plugin --profile desktop add ./plugins/dsh-kimi-orchestrator
```

或者用 GUI：**Plugins → Add plugin** 选目录。开发时用 `link:` 装一次，之后改代码只需重启或重新启用插件行。

### Claude Code 插件安装

每个 clai 启动器使用隔离 profile（`~/.claude-deepseek`、`~/.claude-kimi-code`、`~/.claude-kimi`……），插件要装进对应 profile：

```sh
PROFILE="$HOME/.claude-deepseek"    # clds；clkc 用 ~/.claude-kimi-code

CLAUDE_CONFIG_DIR="$PROFILE" \
  claude plugin marketplace add "$PWD"

CLAUDE_CONFIG_DIR="$PROFILE" \
  claude plugin install clds-english-buddy-for-claude@litang-deepseek-plugin-market

CLAUDE_CONFIG_DIR="$PROFILE" \
  claude plugin install llm-verifier-for-claude@litang-deepseek-plugin-market
```

然后重启对应启动器，在会话里运行 `/clds-english-buddy-for-claude:doctor --probe` 与
`/llm-verifier-for-claude:doctor` 验证。详见各自的
[README](plugins/clds-english-buddy-for-claude/README.md) /
[README](plugins/llm-verifier-for-claude/README.md)。

`llm-verifier-for-claude` 启用后会自动启动插件自带的 MCP server；clds 会话无需额外
配置就能复用 DeepSeek key（按 `api.deepseek.com` 端点校验），clkc/clki 的 token
不会被发给 DeepSeek。

### Antigravity 插件安装

复制到 Antigravity 全局插件目录，或使用 `agy plugin install`：

```sh
cp -R plugins/agy-english-buddy ~/.gemini/config/plugins/english-buddy
cp -R plugins/agy-llm-verifier ~/.gemini/config/plugins/llm-verifier
# 或：agy plugin install ./plugins/agy-english-buddy
#     agy plugin install ./plugins/agy-llm-verifier
```

详见各插件自己的 [README](plugins/agy-english-buddy/README.md) / [README](plugins/agy-llm-verifier/README.md)。

## 生成索引

```sh
npm run index                       # 读 origin 远程，写 index.json
node scripts/build-index.mjs --repo-url https://github.com/<owner>/deepseek-plugin-market
```

没有 git 远程时脚本会报错并给出命令——因为索引里的 `source.url` 必须是绝对地址、`source.commit` 必须是精确的 40 位 sha，编不出来也不能编。

索引里每个版本长这样：

```json
{
  "version": "0.1.0",
  "publishTimestamp": 1795496325,
  "source": {
    "type": "git",
    "url": "https://github.com/<owner>/deepseek-plugin-market",
    "commit": "<40-hex>",
    "path": "plugins/dsh-english-buddy"
  }
}
```

## 测试

```sh
npm test
```

全部离线：`dsh-english-buddy` 的提示改写与历史存储（53 个断言级用例）、`dsh-deepseek-meter` 的状态路由、`dsh-llm-verifier` 的 18 个用例（与上游 Python 实现逐例对拍 + 假 logprob 后端的端到端编排），以及 `clds-english-buddy-for-claude` 的 52 个用例（clds/clkc/clki provider 解析、凭据隔离、manifest/marketplace 一致性、语言检测、注解、literal guard、hook 端到端、报表、配置）。Claude Code 插件的 hook 测试用本地 HTTP 桩，不联网、不需要凭据。

## 发布

见 [docs/PUBLISHING.md](docs/PUBLISHING.md)。最短路径：

```sh
gh repo create deepseek-plugin-market --public --source . --remote origin --push
npm run index
git add index.json && git commit -m "chore: publish index" && git push
```

之后把 `https://raw.githubusercontent.com/<owner>/deepseek-plugin-market/main/index.json` 加进 DSH 的 Discover。

## 许可

ISC。`dsh-english-buddy` 与 `clds-english-buddy-for-claude` 的教练规则、输出格式与参考技能参考 [`xiaolai/english-buddy-for-claude`](https://github.com/xiaolai/english-buddy-for-claude)（ISC，Copyright © 2026 Xiaolai Li）；前者按 DSH 接口重写，后者按 Claude Code + clai provider 接口重写。`dsh-llm-verifier` 是 [`llm-as-a-verifier`](https://github.com/llm-as-a-verifier/llm-as-a-verifier) 的 MIT 许可 JavaScript 移植，许可证见插件目录的 [LICENSE](plugins/dsh-llm-verifier/LICENSE)。
