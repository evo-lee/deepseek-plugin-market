# Kimi 编排器

把“规划/验收”和“实现/运行检查”拆成两个上下文。Kimi K3.1 Pro 是唯一面向用户的编排代理，只读探索并验收。执行器有两种可选模式：

| 模式 preset id | 显示名 | 执行器路由 |
|---|---|---|
| `kimi-orchestrator` | Kimi orchestrator (DeepSeek Flash) | `deepseek-account / deepseek-flash`（DeepSeek V4.1 Flash） |
| `kimi-orchestrator-kimi` | Kimi orchestrator (K2.8 Preview) | `kimi-coding / kimi-for-coding`（Kimi K2.8 Preview） |

两个模式共用同一个执行器 preset `kimi-orchestrator-executor`。执行器在独立子会话里改文件、跑构建和测试，再把带证据的短报告交回来。

## 工作方式

一次实现任务的过程：

1. Kimi 用只读工具查看仓库、消歧、形成计划。
2. Kimi 调用 `delegate_executor({ task })`。`task` 是完整 brief：目标、相关文件、限制、验收条件、要运行的检查。
3. 插件用 DSH 的 `ctx.subagents.startActivation()` 启动本地子代理：
   - `provider: spawn`；
   - `agentPreset: kimi-orchestrator-executor`；
   - `agentOptions` 使用该模式 preset 固定的 provider/model，例如 `deepseek-account / deepseek-flash` 或 `kimi-coding / kimi-for-coding`；
   - `maxDepth: 0`，不能继续委派；
   - `delivery: caller`，结果不通过父会话通知机制送达，而由工具等待并返回。
4. 子代理执行完给出最终文本。工具只取 `text` 块，截断到 `maxReportChars`，把它作为工具结果交回 Kimi。
5. Kimi 看不到子代理的完整工具日志或推理过程，只能看到报告和随后自己读取的文件。它负责验收，必要时再委派一次。

因为 `delegate_executor` 在子代理完成前不会返回，Kimi 会在同一个工具步骤里等结果，随后继续下一步判断。它在概念上类似 Antigravity Orchestrator 的“执行器做完把控制权交回规划器”，但**不是**单会话模型切换：执行器有自己的上下文、会话轨迹和 preset，两个模型不会共享同一条对话。

## 三个 preset

### 两个编排 preset：`kimi-orchestrator` 与 `kimi-orchestrator-kimi`

- 读取文件、图片；搜索代码或文件；网页搜索/抓取；Todo；向用户提问。
- 写文件、编辑、应用补丁和 Bash 关闭。
- 提供 `delegate_executor`。本 preset 内没有 `subagent`、`subagent_fork` 或 `workflow`；两个编排 preset 的唯一区别是 `delegate_executor` 的 `provider`/`model`：前者是 DeepSeek V4.1 Flash，后者是 Kimi K2.8 Preview（`kimi-for-coding`）。
- 系统提示要求它保留最终答复，不虚假宣称做过某事，同一失败不无限重试。

### Kimi orchestrator executor

- 完整文件读写/补丁、搜索、Bash（Windows 使用 PowerShell）、Jobs。
- 没有委派工具，不能继续派生代理。
- 没有向用户提问的工具；遇到缺失的设计决策必须返回阻塞报告。
- 系统提示要求它在结束前给出以下固定字段：

  ```
  Status: completed|blocked|failed
  Summary:
  Changed files:
  Checks:
  Evidence:
  Blockers / decisions:
  ```

执行器的 preset 也会出现在 DSH 的 preset 列表中，因为它必须能被启动；正常使用时选两个 Kimi orchestrator 模式之一即可，不需要也没必要直接选执行器。

## 配置

改对应编排 preset 的 `cordis.patch.yml` 中 `kimi-orchestrator` 插件行配置。字段相同，两个模式分别给 `provider`/`model` 填了不同的默认值：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `provider` | DeepSeek 模式 `deepseek-account`；Kimi 模式 `kimi-coding` | 执行器使用的 provider 路由；若 DeepSeek 只配置了官方 API 路由，可改为 `deepseek-official` |
| `model` | DeepSeek 模式 `deepseek-flash`；Kimi 模式 `kimi-for-coding` | 执行器模型 ID。`kimi-for-coding` 在 Kimi Code 文档中对应 K2.8 Preview |
| `reasoningEffort` | 未设置 | 不设置时沿用该模型的路由默认强度；例如可设 `low` 给机械任务提速 |
| `agentPreset` | `kimi-orchestrator-executor` | 子代理 preset |
| `toolName` | `delegate_executor` | 模型看到的工具名 |
| `maxReportChars` | `24000` | 报告最大字符数；超过会附加截断提示 |

模型和路由来自 DSH 已经配置的 provider/凭据；插件不读取、复制或转发 API key。Kimi 执行模式使用 `kimi-coding` 路由的 Kimi 凭据，DeepSeek 执行模式使用 DeepSeek 路由的凭据，两者不会混用。

根代理和子代理的模型选择是两件事：选任一 orchestrator preset 只决定工具、提示和执行器路由，当前主模型仍由会话模型选择决定。要得到预期分工，根会话应选 Kimi K3.1 Pro（`k3.1-pro`）；两个模式分别把执行器固定到 `deepseek-flash` 或 `kimi-for-coding`。

在本机 profile 里，`k3.1-pro` 已通过 `llm-pi-ai` 的 `modelOverrides` 把 `contextWindow` 设为 262144；K2.8 Preview 的目录容量由 DSH 当前模型目录决定，不随这个 overrides 改变。

## 失败与截断

- 启动失败（模型路由不存在、preset 不存在、容量已满）会让工具调用报错；不会悄悄改用别的模型。
- 子代理返回 `blocked`、`error` 等停止原因时，状态原样显示在工具结果中。若 DSH 提供 `diagnostic`，会一并显示。
- 子代理没有文本报告时返回 `(executor returned no text report)`，不会把空内容伪装成成功报告。
- 报告超过 `maxReportChars` 时保留开头并标注省略了多少字符；需要全文时让执行器把细节写入文件，再自行读取。
- 用户取消或超时会经 `exec.signal` 传播到子代理启动与执行。
- 插件本身不实现重试。重试由 Kimi 根据报告决定，避免两个层级各自重试导致成本倍增。

## 权限与安全

- 在编排 preset 自己提供的工具范围内，根代理的写文件/编辑/补丁和 Bash 被关闭，不只是提示词约束。但 Host 根全局挂载的工具（例如终端、CUA、Team、Timeline 等）仍会被继承；若要“绝对只读”，需要额外限制或卸载这些全局工具。
- 执行器是独立 preset，在它自己提供的工具范围内只有实现所需工具，没有委派、问用户或编排工具。
- 子代理权限范围在启动时固定，不能自行扩大。需要审批的操作在子代理里不会等待用户，而是被拒绝；执行器应把它报告成 `blocked`。
- 插件只登记工具，不新增 session 事件、不落盘自己的状态、不修改 Git 工作树或会话文件。
- 当前不并行派发多个写入者。多个子代理同时改同一个工作树会产生覆盖与冲突；需要并行时，应由调用方显式使用 worktree 或拆成只读调查任务。

## 与 Antigravity Orchestrator 的区别

Antigravity 的 Orchestrator 是内建的模型选项：同一对话、同一轨迹、单 Agent，在两个模型间动态交接，执行器受阻时交还规划器。DSH 本插件采用的是 orchestrator–worker：主代理规划，独立上下文的执行子代理完成工作后返回报告。

这样做的代价是每次委派有子代理启动开销，且执行器看不到主代理没写进 `task` 的上下文；好处是工具与权限天然隔离、执行器上下文不会污染主会话、失败更容易定位。先在这个模型上验证质量、延迟和费用，再决定是否需要单会话 `agent.model.select()` 状态机。

## 开发与测试

```sh
node --check index.js
node --test test/*.test.mjs
```

离线测试覆盖：默认和非法配置、模型工具参数 schema、传入 `startActivation` 的路由与 preset、`delivery: caller` 和 `maxDepth: 0`、阻塞返回、文本提取与截断、空报告、诊断、缺少调用者和启动失败传播。
