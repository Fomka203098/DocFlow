async function* frames(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let data = [],
    event = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      buffer += (done ? decoder.decode() : decoder.decode(value, { stream: true })) + (done ? '\n\n' : '')
      // Keep a trailing CR until we can tell whether the next byte is LF.
      while (true) {
        const end = buffer.search(/[\r\n]/)
        if (end < 0 || (!done && end === buffer.length - 1 && buffer[end] === '\r')) break
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + (buffer.slice(end, end + 2) === '\r\n' ? 2 : 1))
        if (!line) {
          if (data.length) yield { event, data: data.join('\n') }
          data = []
          event = ''
        } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
        else if (line.startsWith('event:')) event = line.slice(6).trim()
      }
      if (done) return
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

async function completion(response, emit, signal, diagnostic = () => {}) {
  let text = '',
    reasoning = '',
    finish,
    usage,
    ended = false
  const calls = new Map()
  if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
    await response.body?.cancel()
    diagnostic({ stream: false })
    throw Error('Провайдер вернул ответ без SSE. Выберите модель или маршрут с поддержкой стриминга.')
  }
  try {
    for await (const { event, data: frame } of frames(response)) {
      signal?.throwIfAborted()
      if (event === 'error') throw Error('Провайдер сообщил об ошибке во время генерации.')
      if (frame === '[DONE]') {
        ended = true
        break
      }
      const chunk = JSON.parse(frame)
      if (chunk.error) throw Error('Провайдер сообщил об ошибке во время генерации.')
      const choice = chunk.choices?.[0]
      const delta = choice?.delta
      const thought = delta?.reasoning_content ?? delta?.reasoning
      diagnostic({
        bytes: Buffer.byteLength(frame),
        reasoning: typeof thought === 'string' ? thought.length : 0,
        content: typeof delta?.content === 'string' ? delta.content.length : 0,
        tools: delta?.tool_calls?.length || 0,
        finish: !!choice?.finish_reason,
        usage: !!chunk.usage,
      })
      if (chunk.usage) {
        usage = Object.fromEntries(
          Object.entries(chunk.usage).filter(
            ([key, value]) =>
              (/^[a-z_]+_tokens$/.test(key) && Number.isFinite(value)) ||
              (/^[a-z_]+_details$/.test(key) && value && typeof value === 'object')
          )
        )
      }
      finish = choice?.finish_reason || finish
      if (typeof thought === 'string' && thought) {
        reasoning += thought
        emit({ type: 'reasoning_delta', text: thought })
      }
      if (typeof delta?.content === 'string' && delta.content) {
        text += delta.content
        emit({ type: 'content_delta', text: delta.content })
      }
      for (const part of delta?.tool_calls || []) {
        if (!Number.isSafeInteger(part.index) || part.index < 0)
          throw Error('Некорректный индекс вызова инструмента.')
        let call = calls.get(part.index)
        if (!call) {
          call = { id: '', type: 'function', function: { name: '', arguments: '' } }
          calls.set(part.index, call)
          emit({ type: 'tool_call_start', index: part.index })
        }
        if (part.id) call.id += part.id
        call.function.name += part.function?.name || ''
        call.function.arguments += part.function?.arguments || ''
        // Keep command and search arguments out of stored events.
        emit({
          type: 'tool_call_delta',
          index: part.index,
          name: ['search_chats', 'run_shell'].includes(call.function.name) ? call.function.name : '',
          received: call.function.arguments.length,
        })
      }
    }
  } catch (e) {
    signal?.throwIfAborted()
    if (e instanceof SyntaxError) throw Error('Провайдер прислал некорректное SSE-событие.')
    if (e instanceof TypeError) throw Error('Соединение с провайдером прервалось во время генерации.')
    throw e
  }
  if (!finish && !ended) throw Error('Соединение с провайдером закрылось до завершения генерации.')
  const reason = ['stop', 'length', 'tool_calls', 'content_filter', 'insufficient_system_resource'].includes(
    finish
  )
    ? finish
    : null
  return { text, reasoning, finish: reason, usage, calls: [...calls].sort(([a], [b]) => a - b) }
}

module.exports = { completion, frames }
