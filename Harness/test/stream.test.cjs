const test = require('node:test')
const assert = require('node:assert/strict')
const { completion } = require('../src/completion-stream.cjs')
const { Providers } = require('../src/providers.cjs')
const { Library } = require('../src/library.cjs')

const headers = { 'Content-Type': 'text/event-stream' }
const frame = (delta, finish_reason) =>
  'data: ' +
  JSON.stringify({
    choices: [{ delta, finish_reason }],
  }) +
  '\r\n\r\n'

test('incremental SSE decodes UTF-8 across chunks and keeps interleaved tool calls by index', async () => {
  const values = [
    ': ping\r\n\r\n',
    frame({ reasoning_content: 'Мысль' }),
    frame({
      tool_calls: [
        { index: 1, id: 'b', function: { name: 'search_' + 'chats', arguments: '{"query":' } },
        { index: 0, id: 'a', function: { name: 'search_chats', arguments: '{"query":"а' } },
      ],
    }),
    frame(
      {
        tool_calls: [
          { index: 0, function: { arguments: '"}' } },
          { index: 1, function: { arguments: '"б"}' } },
        ],
      },
      'tool_calls'
    ),
    'data: {"choices":[],"usage":{"total_tokens":18}}\r\n\r\n',
    'data: [DONE]\r\n\r\n',
  ]
  let source
  const events = []
  const pending = completion(
    new Response(
      new ReadableStream({
        start(controller) {
          source = controller
        },
      }),
      { headers }
    ),
    (event) => events.push(event)
  )
  for (const byte of Buffer.from(values[0] + values[1])) source.enqueue(Uint8Array.of(byte))
  await new Promise(setImmediate)
  assert.deepEqual(events, [{ type: 'reasoning_delta', text: 'Мысль' }])
  source.enqueue(Buffer.from(values.slice(2).join('')))
  source.close()
  const result = await pending
  assert.equal(result.finish, 'tool_calls')
  assert.deepEqual(result.usage, { total_tokens: 18 })
  assert.deepEqual(
    result.calls.map(([index, call]) => [index, call.id, JSON.parse(call.function.arguments).query]),
    [
      [0, 'a', 'а'],
      [1, 'b', 'б'],
    ]
  )
  assert.ok(events.every((e) => !('arguments' in e)))
})

test('DeepSeek tools preserve reasoning and results in the subsequent stream request', async (t) => {
  const api = new Providers({}, {})
  api.models.openrouter = ['deepseek/fixture']
  let requests = 0
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  global.fetch = async (_, options) => {
    const body = JSON.parse(options.body)
    assert.equal(body.stream, true)
    assert.equal(body.tools[0].function.name, 'search_chats')
    requests++
    if (requests === 1) return new Response(null, { status: 422 })
    assert.equal(body.stream_options, undefined)
    if (requests === 2)
      return new Response(
        frame({ reasoning_content: 'Нужен поиск' }) +
          frame(
            {
              tool_calls: [
                { index: 0, id: 'call', function: { name: 'search_chats', arguments: '{"query":"test"}' } },
              ],
            },
            'tool_calls'
          ),
        { headers }
      )
    assert.equal(body.messages.at(-2).reasoning_content, 'Нужен поиск')
    assert.deepEqual(body.messages.at(-1), { role: 'tool', tool_call_id: 'call', content: '[]' })
    return new Response(frame({ content: 'Готово' }, 'stop'), { headers })
  }
  const events = []
  assert.equal(
    await api.answer(
      'openrouter:deepseek/fixture',
      [{ role: 'user', content: 'Начать' }],
      undefined,
      false,
      'chat',
      {
        emit: (e) => events.push(e),
        search: async (query) => {
          assert.equal(query, 'test')
          return []
        },
      }
    ),
    'Готово'
  )
  assert.deepEqual(
    events.filter((e) => e.type === 'step_start').map((e) => e.step),
    [1, 2]
  )
  assert.ok(events.some((e) => e.type === 'tool_result' && Number.isFinite(e.duration)))
})

test('provider errors and incomplete streams keep the already emitted text', async () => {
  for (const end of [
    '',
    'event: error\ndata: failure\n\n',
    'data: {"error":{"message":"internal detail"}}\n\n',
  ]) {
    const seen = []
    await assert.rejects(
      completion(new Response(frame({ content: 'Часть' }) + end, { headers }), (event) => seen.push(event)),
      /провайдер/i
    )
    assert.deepEqual(seen, [{ type: 'content_delta', text: 'Часть' }])
  }
})

test('journal persists independently from conversation context', () => {
  const library = new Library(':memory:')
  const chat = library.createChat()
  const id = library.append(chat, 'user', 'Вопрос')
  library.saveEvents(id, [{ seq: 1, type: 'reasoning_delta', text: 'Шаг' }])
  library.append(chat, 'assistant', 'Ответ')
  assert.equal(library.messages(chat)[0].run.events[0].text, 'Шаг')
  assert.deepEqual(library.context(chat), [
    { role: 'user', content: 'Вопрос' },
    { role: 'assistant', content: 'Ответ' },
  ])
  library.run('DELETE FROM chats WHERE id=?', chat)
  assert.equal(library.all('SELECT * FROM run_events').length, 0)
  library.db.close()
})

test('DeepSeek executes commands only with approval or full access and returns network output', async (t) => {
  const fs = require('node:fs'),
    path = require('node:path')
  const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'harness-shell-'))
  const server = require('node:http').createServer((req, res) => res.end('network-ok'))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const original = global.fetch
  t.after(() => {
    global.fetch = original
    server.close()
    fs.rmSync(cwd, { recursive: true, force: true })
  })
  const api = new Providers({}, {})
  api.models.ocapi = ['go/deepseek-test']
  const command =
    'curl -fsS --noproxy "*" http://127.0.0.1:' + server.address().port + ' > result && cat result'
  let approvals = 0
  for (const full of [false, true]) {
    global.fetch = async (_, options) => {
      const body = JSON.parse(options.body)
      assert.deepEqual(
        body.tools.map((t) => t.function.name),
        ['run_shell']
      )
      const last = body.messages.at(-1)
      if (last.role === 'user')
        return new Response(
          frame(
            {
              tool_calls: [
                {
                  index: 0,
                  id: 'call',
                  function: { name: 'run_shell', arguments: JSON.stringify({ command }) },
                },
              ],
            },
            'tool_calls'
          ),
          { headers }
        )
      assert.equal(last.role, 'tool')
      if (full) assert.equal(JSON.parse(last.content).output, 'network-ok')
      else assert.match(last.content, /отклонил/)
      return new Response(frame({ content: 'OK' }, 'stop'), { headers })
    }
    await api.answer(
      'ocapi:go/deepseek-test',
      [{ role: 'user', content: 'test' }],
      AbortSignal.timeout(5000),
      false,
      'chat',
      {
        emit: () => {},
        cwd,
        full,
        approve: async () => {
          approvals++
          return false
        },
      }
    )
    assert.equal(fs.existsSync(path.join(cwd, 'result')), full)
  }
  assert.equal(approvals, 1)
})

test('stopping a shell task cancels child processes', async () => {
  const { runShell } = require('../src/shell.cjs')
  const c = new AbortController()
  const task = runShell('sleep 30 & wait', process.cwd(), c.signal)
  setTimeout(() => c.abort(), 50)
  await assert.rejects(task, { name: 'AbortError' })
})
