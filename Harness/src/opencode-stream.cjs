const { activity } = require('./activity.cjs')
const { randomBytes } = require('node:crypto')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const readline = require('node:readline')
const { frames } = require('./completion-stream.cjs')

async function openCodeStream(
  binary,
  cwd,
  env,
  model,
  prompt,
  signal,
  emit,
  agent = 'harness-text',
  files = [],
  onSteer
) {
  const lifetime = new AbortController()
  const signals = [lifetime.signal]
  if (signal) signals.push(signal)
  const active = AbortSignal.any(signals)
  active.throwIfAborted()
  const password = randomBytes(32).toString('base64url')
  env = { ...env, PWD: cwd, OPENCODE_SERVER_USERNAME: 'opencode', OPENCODE_SERVER_PASSWORD: password }
  const server = spawn(binary, ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd,
    env,
    signal: active,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const disconnected = new Promise((_, reject) => {
    server.once('error', () => reject(Error('Не удалось запустить поток OpenCode.')))
    server.once('exit', () => reject(Error('Сервер OpenCode завершился.')))
  })
  const lines = readline.createInterface({ input: server.stdout })
  const ready = new Promise((resolve) => {
    lines.on('line', (line) => {
      const match = /^server listening on (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
      if (match) resolve(match[1])
    })
  })
  let timer = setTimeout(() => {
    lifetime.abort(Error('OpenCode не подключился к потоку за 3 минуты.'))
  }, 180000).unref()
  let cliClosed, events
  try {
    const url = await Promise.race([
      ready,
      disconnected,
      once(active, 'abort').then(() => active.throwIfAborted()),
    ])
    const headers = { Authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64') }
    const response = await fetch(url + '/api/event', {
      headers,
      signal: active,
      redirect: 'error',
    })
    if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream'))
      throw Error('Эта версия OpenCode не предоставила поток событий /api/event.')
    events = frames(response)
    const hello = await events.next()
    if (hello.done || JSON.parse(hello.value.data).type !== 'server.connected')
      throw Error('OpenCode не подтвердил подключение к потоку.')
    // Only silence in this session counts. Server heartbeats must not hide a stalled task.
    const resetIdleTimer = () => {
      clearTimeout(timer)
      timer = setTimeout(
        () => {
          lifetime.abort(
            Error('OpenCode не присылал события задачи 15 минут. Проверьте соединение и модель.')
          )
        },
        15 * 60 * 1000
      ).unref()
    }
    resetIdleTimer()
    const cli = spawn(
      binary,
      [
        '--server',
        url,
        'run',
        '--title',
        'Harness',
        '--archived',
        '--format',
        'json',
        '--agent',
        agent,
        '--model',
        model,
        ...files.flatMap((file) => ['--file', file]),
      ],
      { cwd, env, signal: active, stdio: ['pipe', 'ignore', 'ignore'] }
    )
    cli.stdin.on('error', () => {})
    cli.stdin.end(prompt)
    cliClosed = new Promise((resolve) => cli.once('close', resolve))
    const cliFailed = new Promise((_, reject) => {
      const failed = () => reject(Error('OpenCode не смог ответить. Проверьте вход, модель и лимит.'))
      cli.once('error', failed)
      cli.once('close', (code) => {
        if (code !== 0) failed()
      })
    })
    const tools = new Map()
    const toolEvent = (type, data) => {
      const index = data.id
      if (typeof index !== 'string') return
      if (type === 'session.tool.input.started') {
        tools.set(index, {
          received: 0,
          input: '',
          name: /^[\w.-]{1,100}$/.test(data.name) ? data.name : 'Инструмент',
        })
        emit({ type: 'tool_call_start', index, name: tools.get(index).name })
      }
      const tool = tools.get(index)
      if (!tool) return
      if (type === 'session.tool.input.delta' || type === 'session.tool.input.ended') {
        tool.input = (typeof data.text === 'string' ? data.text : tool.input + (data.delta || '')).slice(
          0,
          65536
        )
        tool.received =
          typeof data.text === 'string' ? data.text.length : tool.received + (data.delta?.length || 0)
        emit({ type: 'tool_call_delta', index, name: tool.name, received: tool.received })
      }
      if (type === 'session.tool.called') {
        tool.started = Date.now()
        emit({
          type: 'tool_running',
          index,
          activity: activity(tool.name, data.input) || activity(tool.name, tool.input),
        })
      }
      if (type === 'session.tool.success' || type === 'session.tool.failed') {
        const success = type === 'session.tool.success'
        emit({
          type: success ? 'tool_result' : 'tool_error',
          index,
          text: success
            ? 'OpenCode вернул результат (содержимое скрыто).'
            : 'OpenCode отклонил вызов или получил ошибку.',
          duration: Date.now() - (tool.started || Date.now()),
        })
        tools.delete(index)
      }
    }
    const consume = async () => {
      let session,
        step = 0,
        text = ''
      for await (const { data: frame } of events) {
        const { type, data } = JSON.parse(frame)
        if (type === 'session.created' && data.agent === agent) session ||= data.sessionID
        if (!session || data?.sessionID !== session) continue
        resetIdleTimer()
        if (process.env.HARNESS_STREAM_DEBUG === '1')
          console.info(
            '[Harness stream] opencode',
            Date.now(),
            type,
            typeof data.delta === 'string' ? data.delta.length : 0
          )
        if (type.startsWith('session.tool.')) toolEvent(type, data)
        if (type === 'session.execution.started') {
          onSteer?.(async (text, extra = []) => {
            const files = extra.map(({ name, mime, data }) => ({
              name,
              uri: 'data:' + (mime || 'application/octet-stream') + ';base64,' + data.toString('base64'),
            }))
            const reply = await fetch(url + '/api/session/' + encodeURIComponent(session) + '/prompt', {
              method: 'POST',
              headers: { ...headers, 'Content-Type': 'application/json' },
              signal: AbortSignal.any([active, AbortSignal.timeout(30000)]),
              redirect: 'error',
              body: JSON.stringify({ text, files, delivery: 'steer' }),
            })
            if (!reply.ok || (await reply.json()).data?.delivery !== 'steer')
              throw Error('OpenCode не принял уточнение.')
          })
        }
        if (type === 'session.step.started') {
          text = ''
          emit({ type: 'step_start', step: ++step })
        }
        if (type === 'session.step.first-token') emit({ type: 'generation_started' })
        if (type === 'session.step.streamed') emit({ type: 'generation_streamed' })
        if (type === 'session.reasoning.delta') emit({ type: 'reasoning_delta', text: data.delta })
        if (type === 'session.text.delta') {
          text += data.delta
          emit({ type: 'content_delta', text: data.delta })
        }
        if (type === 'session.step.ended') {
          emit({ type: 'step_end', finish: data.finish, usage: data.tokens, source: 'opencode' })
          if (data.finish === 'length')
            emit({ type: 'notice', text: 'Достигнут лимит токенов. Ответ может быть неполным.' })
        }
        if (type === 'session.execution.failed' || type === 'session.execution.interrupted')
          throw Error('OpenCode прервал генерацию. Проверьте соединение и доступность модели.')
        if (type === 'session.execution.succeeded') return text
      }
      throw Error('Поток OpenCode закрылся до завершения генерации.')
    }
    return await Promise.race([consume(), cliFailed, disconnected])
  } catch (error) {
    // Aborting a spawned process also emits "error". Preserve the original cause.
    active.throwIfAborted()
    throw error
  } finally {
    clearTimeout(timer)
    lifetime.abort()
    await events?.return().catch(() => {})
    lines.close()
    await cliClosed
    if (server.exitCode === null && server.signalCode === null && server.pid)
      await new Promise((resolve) => server.once('close', resolve))
  }
}

module.exports = { openCodeStream }
