// Exercise the installed engines against a local fixture without a user account.
const http = require('node:http')
const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'harness-engines-'))
for (const name of [
  'HOME',
  'CODEX_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
]) {
  process.env[name] = path.join(root, name)
  fs.mkdirSync(process.env[name])
}
process.env.OPENCODE_DISABLE_MODELS_FETCH = 'true'
process.env.NO_PROXY = '127.0.0.1,localhost'
const { Codex } = require('../src/codex.cjs')
const { Providers } = require('../src/providers.cjs')
let steeredBody, delivery, sendNote
let next,
  completed = false,
  serial = 0,
  ocRequests = 0
const server = http.createServer(async (req, res) => {
  let data = ''
  for await (const chunk of req) data += chunk
  if (req.url.endsWith('chat/completions')) {
    ocRequests++
    const body = JSON.parse(data)
    if (body.model === 'reader-fixture') {
      const names = body.tools.map((t) => t.function.name)
      assert.ok(
        names.includes('read') &&
          !names.some((n) => ['shell', 'bash', 'edit', 'write', 'webfetch'].includes(n)),
        names.join(',')
      )
    } else if (body.model === 'agent-fixture') {
      if (data.includes('live-note')) steeredBody = data

      const names = body.tools.map((t) => t.function.name)
      assert.ok(
        (names.includes('shell') || names.includes('bash')) && names.includes('webfetch'),
        names.join(',')
      )
    } else {
      assert.equal(body.model, 'fixture')
      assert.ok(
        !body.tools?.some((t) => ['shell', 'bash', 'read', 'write', 'edit'].includes(t.function?.name))
      )
    }
    res.setHeader('content-type', 'text/event-stream')
    const deltas = [
      { role: 'assistant' },
      { reasoning_content: 'Мысль' },
      { content: 'Ответ ' },
      { content: 'модели' },
      {},
    ]
    for (const delta of deltas) {
      await new Promise((resolve) => setTimeout(resolve, 260))
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'msg',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: Object.keys(delta).length ? null : 'stop' }],
          }) +
          '\n\n'
      )
    }
    completed = true
    return res.end('data: [DONE]\n\n')
  }
  if (!req.url.includes('responses')) {
    res.statusCode = 404
    return res.end()
  }
  res.setHeader('Content-Type', 'text/event-stream')
  const event = (type, obj) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...obj }) + '\n\n')
  const id = 'r' + ++serial
  event('response.created', { response: { id, status: 'in_progress' } })
  const item = next
    ? {
        id: 'fc' + serial,
        type: 'function_call',
        name: next.name,
        call_id: 'cmd' + serial,
        arguments: JSON.stringify(next.args),
      }
    : {
        id: 'msg' + serial,
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Готово' }],
      }
  next = null
  event('response.output_item.added', { output_index: 0, item })
  event('response.output_item.done', { output_index: 0, item })
  event('response.completed', { response: { id, status: 'completed', output: [item] } })
  res.end()
})
server.listen(0, '127.0.0.1', async () => {
  const base = 'http://127.0.0.1:' + server.address().port + '/v1'
  fs.writeFileSync(
    path.join(process.env.CODEX_HOME, 'config.toml'),
    'model_provider = "mock"\nmodel = "gpt-5.5"\n[model_providers.mock]\nname = "mock"\nbase_url = "' +
      base +
      '"\nwire_api = "responses"\n'
  )
  const c = new Codex(root)
  try {
    let approvals = 0,
      asked = 0,
      searches = 0
    const test = async (name, args, options = {}) => {
      next = { name, args }
      const reply = await c.run({
        cwd: root,
        full: false,
        signal: AbortSignal.timeout(30000),
        messages: [{ role: 'user', content: 'Test' }],
        notify: () => {},
        search: () => {
          searches++
          return []
        },
        confirm: async () => {
          approvals++
          return true
        },
        ...options,
      })
      assert.equal(reply, 'Готово')
    }
    const command = {
      cmd: 'printf harness > test.txt',
      sandbox_permissions: 'require_escalated',
      justification: 'Создать тестовый файл?',
    }
    let steer,
      delivered = false
    await test('exec_command', command, {
      onSteer: (fn) => {
        steer = fn
      },
      confirm: async () => {
        await steer('Also check the result')
        delivered = true
        return false
      },
    })
    assert.ok(delivered)
    assert.equal(fs.existsSync(path.join(root, 'test.txt')), false)
    await test('exec_command', command)
    assert.equal(approvals, 1)
    assert.equal(fs.readFileSync(path.join(root, 'test.txt'), 'utf8'), 'harness')
    await test('exec_command', { cmd: 'printf allowed > full.txt' }, { full: true })
    assert.equal(fs.readFileSync(path.join(root, 'full.txt'), 'utf8'), 'allowed')
    assert.equal(approvals, 1)
    await test('search_chats', { query: 'история' })
    assert.equal(searches, 1)
    const helper = {
      label: 'test',
      ask: async (q) => {
        assert.equal(q, 'текст')
        asked++
        return 'Тест'
      },
    }
    await test('consult_model', { task: 'текст' }, { helper, confirm: async () => false })
    assert.equal(asked, 0)
    await test('consult_model', { task: 'текст' }, { helper })
    assert.equal(asked, 1)
    console.log('Codex · permissions, file writes, memory and assistant delegation passed')
    const dir = path.join(process.env.XDG_CONFIG_HOME, 'opencode')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'opencode.json'),
      JSON.stringify({
        provider: {
          fixture: {
            npm: '@ai-sdk/openai-compatible',
            name: 'Fixture',
            options: { baseURL: base, apiKey: 'test' },
            models: {
              fixture: { name: 'Fixture' },
              'reader-fixture': { name: 'Reader' },
              'agent-fixture': { name: 'DeepSeek Fixture' },
            },
          },
        },
        enabled_providers: ['fixture'],
        small_model: 'fixture/fixture',
      })
    )
    const p = new Providers({ all: () => [] }, { isEncryptionAvailable: () => false })
    p.models.opencode = ['fixture/fixture']
    const events = []
    const answer = await p.answer(
      'opencode:fixture/fixture',
      [{ role: 'user', content: 'Проверка' }],
      AbortSignal.timeout(35000),
      false,
      undefined,
      {
        emit: (e) => events.push({ ...e, completed }),
      }
    )
    assert.equal(answer, 'Ответ модели')
    assert.equal(ocRequests, 1)
    assert.ok(events.some((e) => e.type === 'reasoning_delta' && e.text === 'Мысль' && !e.completed))
    assert.ok(events.some((e) => e.type === 'content_delta' && e.text === 'Ответ ' && !e.completed))
    p.models.opencode.push('fixture/agent-fixture')
    const agentAnswer = await p.answer(
      'opencode:fixture/agent-fixture',
      [{ role: 'user', content: 'Проверка' }],
      AbortSignal.timeout(35000),
      false,
      'chat',
      {
        full: true,
        cwd: root,
        onSteer: (fn) => {
          sendNote = fn
        },
        emit: (e) => {
          if (e.type === 'content_delta' && !delivery)
            delivery = sendNote('live-note', [
              {
                name: 'sample.png',
                mime: 'image/png',
                data: Buffer.from(
                  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
                  'base64'
                ),
              },
            ]).catch((e) => e)
        },
      }
    )
    assert.ok(delivery)
    assert.equal(await delivery, undefined)
    assert.ok(steeredBody, 'model must receive the note')
    assert.match(steeredBody, /image_url|sample.png/)
    assert.equal(agentAnswer, 'Ответ модели')
    p.models.opencode.push('fixture/reader-fixture')
    assert.equal(
      await p.answer(
        'opencode:fixture/reader-fixture',
        [{ role: 'user', content: 'Test' }],
        AbortSignal.timeout(35000),
        false,
        'chat',
        { emit: () => {}, readOnly: true, cwd: root }
      ),
      'Ответ модели'
    )
    assert.ok(fs.existsSync(root))
    console.log('OpenCode · text and OpenCode agent profiles passed')
  } finally {
    c.close()
    server.close()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
