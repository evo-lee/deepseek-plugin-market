# LLM 验证器

把 [LLM-as-a-Verifier](https://github.com/llm-as-a-verifier/llm-as-a-verifier)
的细粒度奖励做成三个 Agent 工具，并在设置页列出每次运行。

## 和打分式 Judge 的区别

Judge 把模型的回答压成一个标签。这里读的是模型在答案位置的
**token 级 logprob 分布**：让验证模型在 A–T 的 20 级量表上评分，奖励是这个
分布下等级值的期望，再对多条判据和多次重复取平均。所以"两个都算对"的候选
也会得到略有差异的分数，这正是它能给几乎相同的候选排出名次的原因。

## 三个工具

- **`verifier_select`** — Best-of-N。用概率枢轴锦标赛（Probabilistic Pivot
  Tournament）打分，只比较 `N + 2k(N-k)` 个有向对，而不是全部 `N(N-1)` 个：
  枢轴数固定时对 `N` 线性。返回胜者、完整排名和每个候选的平均偏好。奇数
  次重复会交换 A/B 槽位，抵消验证模型的位置偏好。
- **`verifier_compare`** — 一对 A/B 的原始奖励，取值 [0, 1]。用来确认改一版
  是不是真的更好。单次有向调用不抵消位置偏好。
- **`verifier_track`** — 一条轨迹的进度曲线。一次验证调用评完所有检查点
  （"Agent 当前状态是否已能满足评分标准？"），所以成本不随轨迹长度增长。
  这条刻度是另一套语义：A 表示没有进展，T 表示已验证完成。

内置的 skill 会告诉 Agent 什么时候值得花这些 token、候选里该写什么、曲线
怎么读。

## 前提

后端必须返回 token 级 logprob。插件不经过 Harness 的 LLM 通道，因为那条
通道只传文本和工具调用。

- 把 `DEEPSEEK_API_KEY` 放进凭据记录（`~/.dsh/.env`），或放在启动 Harness
  的环境里。默认模型 `deepseek-flash` 提供 logprob 和推理。
- 支持 logprob 的 OpenAI 兼容服务（vLLM、SGLang）也可以：把 `backend` 设为
  `openai`，再设 `baseURL`。
- 这个移植没有实现 Gemini / Vertex。

没有密钥时工具会直接报配置错误，不会返回猜测的分数；设置页会把密钥标为
未配置。

## 配置

`cordis.patch.yml` 里 `config` 下的键都是可选的，缺省值见下表。

| 键 | 默认 | 含义 |
|---|---|---|
| `backend` | `deepseek` | `deepseek` 附带思考参数；`openai` 发送普通 logprob 请求 |
| `model` | `deepseek-flash` | 验证模型 |
| `baseURL` | DeepSeek API | 任意 OpenAI 兼容端点 |
| `apiKeyRef` | `DEEPSEEK_API_KEY` | 读取密钥的凭据名 |
| `reasoningEffort` | `high` | `off`、`low`、`high`、`max`（仅 DeepSeek） |
| `maxTokens` | `65536` | 输出预算；推理与答案共用，太小会在打出分数前被截断 |
| `nEvaluations` | `2` | `verifier_select` 每次比较的重复次数；compare 和 track 默认 1 |
| `pivots` | `2` | 锦标赛枢轴数 |
| `concurrency` | `8` | 并发验证调用数 |

## 成本

一次调用 = 一个有向对 × 一条判据 × 一次重复，并且会把两份候选文本都带进
prompt。5 个候选、2 个枢轴、2 条判据、2 次重复大约是 48 次调用。
`nEvaluations` 是最省钱的旋钮；`pivots` 用来在排名靠前的候选上换准确度。

## 限制

- 运行记录只在内存里：最多 20 条，Harness 重启即清空。它不是会话记录，不会
  被重放或导出。
- 分数不会跨运行缓存，重跑同一次比较会重新计费。
- 不向验证模型传图片，因此没有多模态打分。
- 分数只取决于你给的判据和候选文本。只声称成功、不展示输出的候选会被打低
  分，这是设计使然。
- 锦标赛是采样的：相邻候选差距在 0.05 以内属于噪声。

移植自上游 MIT 许可的 Python 包；打分、prompt 文本和锦标赛逻辑都逐例与它
对拍验证。
