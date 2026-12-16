const { usageDetails } = require('./token-usage.cjs')

const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : undefined)
const LIMITS = [
  [/deepseek[-_ ]?v4/i, 1000000],
  [/deepseek/i, 128000],
  [/gpt-4\.1/i, 1047576],
  [/gpt-4o|gpt-4-turbo/i, 128000],
  [/gpt-5/i, 400000],
  [/^o[134](?:$|[-_.])/i, 200000],
  [/claude/i, 200000],
  [/gemini/i, 1000000],
  [/kimi/i, 256000],
  [/glm/i, 200000],
  [/qwen/i, 131072],
  [/llama|mistral|mixtral/i, 128000],
]

function contextLimit(model) {
  if (typeof model !== 'string' || !model.trim()) return null
  const name = model.split('/').pop()
  for (const [pattern, limit] of LIMITS) if (pattern.test(name)) return limit
  return null
}

function summarize(messages, options = {}) {
  const sums = { input: 0, output: 0, total: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
  const present = { input: false, output: false, total: false }
  const add = (key, value) => {
    const n = count(value)
    if (n == null) return
    sums[key] += n
    if (key in present) present[key] = true
  }
  let userMessages = 0,
    assistantMessages = 0,
    errorMessages = 0,
    toolCalls = 0,
    context = null,
    measuredTokens = 0,
    generationMs = 0,
    lastSpeed = null,
    latestRun = null
  for (const message of messages) {
    if (message.role === 'user') userMessages++
    else if (message.role === 'assistant') assistantMessages++
    else if (message.role === 'error') errorMessages++
    const events = Array.isArray(message.run?.events) ? message.run.events : null
    if (!events) continue
    const run = {
      input: 0,
      output: 0,
      total: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      tokens: 0,
      duration: 0,
      toolCalls: 0,
      speed: null,
      measured: false,
    }
    const runAdd = (key, value) => {
      const n = count(value)
      if (n == null) return
      run[key] += n
    }
    let hasBreakdown = false,
      sawUsage = false
    for (const event of events) {
      if (!event || typeof event !== 'object') continue
      if (event.type === 'token_usage') {
        sawUsage = true
        for (const key of ['input', 'output', 'total', 'reasoning', 'cacheRead', 'cacheWrite']) {
          add(key, event[key])
          runAdd(key, event[key])
        }
        if (event.reasoning != null || event.cacheRead != null || event.cacheWrite != null)
          hasBreakdown = true
        if (event.total != null) context = event.total
        else if (event.input != null && event.output != null) context = event.input + event.output
        if (Number.isFinite(event.duration) && event.duration > 0 && count(event.output) > 0) {
          run.tokens += event.output
          run.duration += event.duration
        }
      } else if (event.type === 'tool_call_start') {
        toolCalls++
        run.toolCalls++
      }
    }
    if (!hasBreakdown) {
      // Older stored events only kept usage details inside the raw step_end event.
      for (const event of events) {
        if (event?.type !== 'step_end' || !event.usage) continue
        const details = usageDetails(event.usage)
        for (const key of ['reasoning', 'cacheRead', 'cacheWrite']) {
          const n = count(details[key])
          if (n != null) {
            add(key, n)
            runAdd(key, n)
          }
        }
        if (!sawUsage && context == null) {
          const usage = event.usage
          context =
            event.source === 'opencode'
              ? (count(usage.input) ?? 0) +
                (count(usage.cache?.read) ?? 0) +
                (count(usage.cache?.write) ?? 0) +
                (count(usage.output) ?? 0) +
                (count(usage.reasoning) ?? 0)
              : count(usage.total_tokens) ?? null
        }
      }
    }
    if (run.duration > 0) {
      run.speed = (1000 * run.tokens) / run.duration
      run.measured = true
      measuredTokens += run.tokens
      generationMs += run.duration
      lastSpeed = run.speed
    }
    latestRun = run
  }
  const limit = count(options.limit) ?? null
  return {
    messages: messages.length,
    userMessages,
    assistantMessages,
    errorMessages,
    input: present.input ? sums.input : null,
    output: present.output ? sums.output : null,
    total: present.total ? sums.total : present.input || present.output ? sums.input + sums.output : null,
    reasoning: sums.reasoning,
    cacheRead: sums.cacheRead,
    cacheWrite: sums.cacheWrite,
    context,
    limit,
    usagePercent: limit && context != null ? Math.round((100 * context) / limit) : null,
    lastSpeed,
    averageSpeed: generationMs > 0 ? (1000 * measuredTokens) / generationMs : null,
    generationMs: generationMs || null,
    toolCalls,
    latestRun,
    created: options.created ?? null,
    updated: options.updated ?? null,
    folder: options.folder ?? null,
  }
}

module.exports = { summarize, contextLimit }
