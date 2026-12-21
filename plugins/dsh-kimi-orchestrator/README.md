# Kimi 编排器

给 DeepSeek Harness 增加两个分工明确的编排 preset：**Kimi K3.1 Pro 负责只读规划、委派和验收**，执行器可以是 **DeepSeek V4.1 Flash**，也可以是 Kimi Code 自带的 **Kimi K2.8 Preview**（模型 ID `kimi-for-coding`）。执行器负责实现、运行检查并回报证据。

它不是“同一个对话里自动来回换模型”。每次实现任务都会启动一个新的本地执行子代理，使用独立的上下文和执行器 preset；`delegate_executor` 会阻塞到子代理给出最终报告，然后 Kimi 在同一次工具结果后继续判断下一步。

## 组成

| 组件 | 作用 |
|---|---|
| `kimi-orchestrator` preset（显示名 `Kimi orchestrator (DeepSeek Flash)`） | 只保留读取、搜索、网页、Todo、问用户等规划工具；不提供写文件或 Bash（指本 preset 自己提供的工具）。挂载固定到 `deepseek-account / deepseek-flash` 的 `delegate_executor` |
| `kimi-orchestrator-kimi` preset（显示名 `Kimi orchestrator (K2.8 Preview)`） | 同样的规划工具和提示；挂载固定到 `kimi-coding / kimi-for-coding` 的 `delegate_executor` |
| `delegate_executor` Host 插件 | 用 `spawn` 启动子代理，把模型固定为所在 preset 配置的路由，指定 `kimi-orchestrator-executor` preset 与 `maxDepth: 0`，等待最终报告后返回 |
| `kimi-orchestrator-executor` preset | 两个模式共用的实现角色；有文件、搜索、Bash/PowerShell 和 Jobs 工具，没有委派、问用户或编排工具 |

执行器默认返回纯文本报告；`delegate_executor` 只把其中的 `text` 块交给 Kimi，并按 `maxReportChars` 截断，截断会明确标注。

## 使用

1. 确认当前 DSH profile 已配置 Kimi Code 路由（例如 `kimi-coding`）；如果要用 DeepSeek 执行模式，还需要 DeepSeek 路由（例如 `deepseek-account`）。
2. 安装本 bundle（本地开发可用 `dsh plugin --profile desktop add ./plugins/dsh-kimi-orchestrator`，或在 Plugins → Add plugin 选择该目录）。
3. 新开一个会话，在当前模型中选择 **Kimi K3.1 Pro**（模型 ID `k3.1-pro`，思考级别可先用 `high`），再按执行器选择 Agent preset：
   - **Kimi orchestrator (DeepSeek Flash)** → `kimi-orchestrator` preset，执行器用 `deepseek-account / deepseek-flash`；
   - **Kimi orchestrator (K2.8 Preview)** → `kimi-orchestrator-kimi` preset，执行器用 `kimi-coding / kimi-for-coding`。

   单独切换模型不会自动切换 preset。
4. 给 Kimi 一个实现任务。它会先用只读工具查看仓库，然后调用 `delegate_executor`，收到报告后决定验收、重试还是向用户说明阻塞。

如果当前账号的 DeepSeek 路由名不是 `deepseek-account`，改第一个编排 preset 里 `kimi-orchestrator` 插件行的 `provider`（或使用 `deepseek-official`）。`reasoningEffort` 也可以显式设为 `low`，但默认不写该字段，沿用模型默认值。

## 配置

两个编排 preset 各有一个 `kimi-orchestrator` 插件行；配置字段相同，随模式预设好不同的 `provider`/`model`：

| 字段 | 默认值 | 含义 |
|---|---|---|
| `toolName` | `delegate_executor` | 暴露给编排代理的工具名 |
| `provider` | `deepseek-account` | 执行器的模型 provider 路由 |
| `model` | `deepseek-flash` | 执行器的模型 ID |
| `agentPreset` | `kimi-orchestrator-executor` | 执行子代理使用的 Agent preset |
| `reasoningEffort` | 未设置 | 传给执行器的思考强度；不设置表示使用适配器默认值 |
| `maxReportChars` | `24000` | 返回给 Kimi 的执行报告最大字符数 |

## 边界

- 在 orchestration preset 的插件列表里，只有根编排代理能看到 `delegate_executor`；执行器子代理看自己的 preset，没有这个工具。Host 根上全局挂载的插件工具仍会被所有 Agent 继承，因此这里说的“只读”只约束本 preset 自己提供的工具，不是封闭沙箱。
- 编排代理在本 preset 内的写文件、编辑、应用补丁和 Bash 工具被关闭；它仍可读文件、搜代码和查资料。
- 子代理权限范围在启动时固定，不能从内部扩大。需要审批的操作不会弹窗，而是失败；执行器应停止并把阻塞交回编排代理。
- 每次 `delegate_executor` 只处理一个任务，子代理完成前工具调用保持等待。需要多个独立任务时可以依次委派；当前版本不提供并行 fan-out。
- 这不是 Antigravity 式“同一对话、同一轨迹双向切模型”。它用独立执行上下文换取更清晰的工具隔离、权限边界和可恢复性。
- 任务质量取决于任务说明。Kimi 应给执行器完整的 brief（目标、范围、验收条件、必须运行的检查），而不是一句模糊要求。

## 开发

```sh
node --check index.js
node --test test/*.test.mjs
```

测试完全离线：不调用 Kimi、DeepSeek 或网络，用假的 `ctx.subagents` 和 `ctx.tools` 验证 schema、激活参数、阻塞返回、截断与失败传播。
