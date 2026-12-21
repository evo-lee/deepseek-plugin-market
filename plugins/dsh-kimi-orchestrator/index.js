/**
 * Host half of `dsh-kimi-orchestrator`.
 *
 * Exposes one blocking delegation tool. The calling orchestrator hands over a
 * self-contained brief; a fresh local child agent runs it on the configured
 * executor model and role, then the final report returns as the tool result.
 * The tool owns no provider credentials: the child uses the routes already
 * configured in DSH through `ctx.subagents`.
 *
 * The plugin is intentionally mounted inside the `kimi-orchestrator` preset,
 * not at the Host root, so executor children in another preset never see it.
 */

/** Plugin name used by the loader. */
export const name = 'kimi-orchestrator'

/** Delegation needs the tool registry and the shared subagent runtime. */
export const inject = ['tools', 'subagents']

/** Tool name used by the shipped preset. */
export const DEFAULT_TOOL_NAME = 'delegate_executor'

/** Child preset that receives only implementation tools. */
export const DEFAULT_EXECUTOR_PRESET = 'kimi-orchestrator-executor'

/** Default executor route in this profile. */
export const DEFAULT_PROVIDER = 'deepseek-account'
export const DEFAULT_MODEL = 'deepseek-flash'

const DEFAULT_MAX_REPORT_CHARS = 24_000
const NO_REPORT = '(executor returned no text report)'

/**
 * Validate one optional non-empty string setting.
 * @param value - raw setting value.
 * @param key - setting name for the error message.
 * @param fallback - value used when the setting is omitted.
 * @returns the validated string.
 */
function textSetting(value, key, fallback) {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`kimi-orchestrator: "${key}" must be a non-empty string`)
  }
  return value.trim()
}

/**
 * Validate one optional positive-integer setting.
 * @param value - raw setting value.
 * @param key - setting name for the error message.
 * @param fallback - value used when the setting is omitted.
 * @returns the validated integer.
 */
function positiveIntegerSetting(value, key, fallback) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`kimi-orchestrator: "${key}" must be a positive safe integer`)
  }
  return value
}

/**
 * Resolve and validate the plugin row configuration.
 * @param raw - the row's `config` mapping, if any.
 * @returns complete settings for the registered tool.
 */
export function resolveOptions(raw) {
  const given = raw !== null && typeof raw === 'object' ? raw : {}
  const reasoningEffort = given.reasoningEffort === undefined || given.reasoningEffort === null
    ? undefined
    : textSetting(given.reasoningEffort, 'reasoningEffort')
  return {
    toolName: textSetting(given.toolName, 'toolName', DEFAULT_TOOL_NAME),
    provider: textSetting(given.provider, 'provider', DEFAULT_PROVIDER),
    model: textSetting(given.model, 'model', DEFAULT_MODEL),
    agentPreset: textSetting(given.agentPreset, 'agentPreset', DEFAULT_EXECUTOR_PRESET),
    reasoningEffort,
    maxReportChars: positiveIntegerSetting(
      given.maxReportChars, 'maxReportChars', DEFAULT_MAX_REPORT_CHARS),
  }
}

/**
 * Extract the child's final text blocks.
 * @param blocks - subagent output blocks.
 * @returns joined text, or the empty string.
 */
function textOf(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/**
 * Bound the report returned to the orchestrator without silently losing the
 * fact that it was truncated.
 * @param text - complete final text.
 * @param limit - maximum retained characters.
 * @returns the bounded report.
 */
function boundReport(text, limit) {
  if (text.length === 0) return NO_REPORT
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}… [truncated: ${text.length - limit} more characters]`
}

/** The JSON Schema shared by the model-facing tool and its canonical result. */
const taskParameter = {
  type: 'string',
  description:
    'A self-contained implementation brief: objective, relevant files and '
    + 'constraints, acceptance checks, and what the report must include.',
}

/**
 * Register the blocking executor tool.
 * @param ctx - plugin context carrying `tools` and `subagents`.
 * @param rawConfig - optional row configuration.
 */
export function apply(ctx, rawConfig) {
  const options = resolveOptions(rawConfig)
  const agentOptions = {
    provider: options.provider,
    model: options.model,
    ...(options.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: options.reasoningEffort }),
  }

  ctx.effect(() => ctx.tools.register({
    name: options.toolName,
    description:
      'Delegate one coherent coding task to the configured executor. The '
      + 'executor runs in a fresh context and returns its final report as this '
      + 'tool result. Use this for implementation, debugging, or running tests; '
      + 'the caller keeps responsibility for planning, acceptance, and the '
      + 'user-facing answer.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task: taskParameter,
      },
      required: ['task'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['status', 'report'],
        properties: {
          status: { type: 'string' },
          report: { type: 'string' },
          childId: { type: 'string' },
          diagnostic: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `status: ${value.status}\n${value.report}`
          + (value.diagnostic ? `\n\ndiagnostic: ${value.diagnostic}` : ''),
      }],
    },
    presentCall: (args) => ({
      card: 'generic',
      title: 'Executor task',
      kind: 'other',
      rawInput: args.task,
    }),
    async execute(args, exec) {
      if (!exec.agent) {
        throw new Error('delegate_executor requires a calling agent')
      }

      const run = await ctx.subagents.startActivation({
        provider: 'spawn',
        label: 'executor task',
        prompt: [{ type: 'text', text: args.task }],
        parent: exec.agent,
        signal: exec.signal,
        delivery: 'caller',
        agentPreset: options.agentPreset,
        maxDepth: 0,
        agentOptions,
      })

      const result = await run.result
      return {
        status: result.stopReason,
        report: boundReport(textOf(result.output), options.maxReportChars),
        childId: String(run.childId),
        ...(typeof result.diagnostic !== 'string' || result.diagnostic.length === 0
          ? {}
          : { diagnostic: String(result.diagnostic) }),
      }
    },
  }))
}
