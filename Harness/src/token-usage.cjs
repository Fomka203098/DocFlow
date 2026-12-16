const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : undefined)

function usageDetails(raw = {}) {
  const reasoning =
    count(raw.reasoning) ??
    count(raw.reasoning_tokens) ??
    count(raw.completion_tokens_details?.reasoning_tokens) ??
    count(raw.output_tokens_details?.reasoning_tokens)
  const cacheRead =
    count(raw.cache?.read) ??
    count(raw.cached_tokens) ??
    count(raw.prompt_tokens_details?.cached_tokens) ??
    count(raw.input_tokens_details?.cached_tokens) ??
    count(raw.prompt_cache_hit_tokens)
  const cacheWrite =
    count(raw.cache?.write) ??
    count(raw.cache_creation_input_tokens) ??
    count(raw.prompt_tokens_details?.cache_write_tokens)
  return {
    ...(reasoning != null && { reasoning }),
    ...(cacheRead != null && { cacheRead }),
    ...(cacheWrite != null && { cacheWrite }),
  }
}

function chatUsage(raw) {
  const total = count(raw.total_tokens)
  let input = count(raw.prompt_tokens)
  let output = count(raw.completion_tokens)
  if (input == null && output != null) input = count(total - output)
  if (output == null && input != null) output = count(total - input)
  return { input, output, total: total ?? count(input + output), ...usageDetails(raw) }
}

function openCodeUsage(raw) {
  const input = count(raw.input)
  const output = count(raw.output)
  const prompt =
    input == null ? undefined : input + (count(raw.cache?.read) ?? 0) + (count(raw.cache?.write) ?? 0)
  const generated = output == null ? undefined : output + (count(raw.reasoning) ?? 0)
  return { input: prompt, output: generated, total: count(prompt + generated), ...usageDetails(raw) }
}

function trackUsage(emit, clock = () => performance.now()) {
  let first, last, streamed, previous

  function report(usage) {
    const duration = (streamed ?? last) - first
    first = last = streamed = undefined
    emit({
      type: 'token_usage',
      ...usage,
      // Bursts delivered in one batch cannot reliably measure generation speed.
      ...(usage.output > 0 && duration >= 50 && { duration }),
    })
  }

  return (event) => {
    switch (event.type) {
      case 'step_start':
        first = last = streamed = undefined
        break
      case 'generation_started':
        first = clock()
        return
      case 'generation_streamed':
        streamed = clock()
        return
      case 'content_delta':
      case 'reasoning_delta':
      case 'tool_call_start':
      case 'tool_call_delta':
        last = clock()
        first ??= last
        break
      case 'step_end':
        report(event.usage ? (event.source === 'opencode' ? openCodeUsage : chatUsage)(event.usage) : {})
        break
      case 'codex_usage': {
        const { inputTokens, outputTokens, totalTokens, reasoningOutputTokens, cachedInputTokens } =
          event.usage
        const current = {
          input: count(inputTokens),
          output: count(outputTokens),
          total: count(totalTokens),
          reasoning: count(reasoningOutputTokens),
          cacheRead: count(cachedInputTokens),
        }
        const usage = {}
        for (const key of ['input', 'output', 'total', 'reasoning', 'cacheRead'])
          if (current[key] != null) usage[key] = count(current[key] - (previous?.[key] ?? 0))
        if (usage.total > 0 || usage.input > 0 || usage.output > 0) report(usage)
        previous = current
        return
      }
    }
    emit(event)
  }
}

module.exports = { trackUsage, usageDetails }
