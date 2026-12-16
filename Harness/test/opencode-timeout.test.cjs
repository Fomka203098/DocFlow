const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { tmpdir } = require('node:os')
const { openCodeStream } = require('../src/opencode-stream.cjs')

const minute = 60000
for (const mode of ['progress', 'idle', 'cancel']) {
  test('OpenCode Desktop timer · ' + mode, { timeout: 5000 }, async (t) => {
    const dir = fs.mkdtempSync(tmpdir() + '/oc-timer-')
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const binary = dir + '/fixture'
    fs.writeFileSync(binary, '#!/bin/sh\necho "server listening on http://127.0.0.1:1234"\nexec sleep 10\n', {
      mode: 0o700,
    })
    const user = new AbortController()
    t.mock.timers.enable({ apis: ['setTimeout'] })
    t.mock.method(global, 'fetch', async (_, { signal }) => {
      const body = new ReadableStream({
        start(controller) {
          signal.addEventListener('abort', () => controller.error(signal.reason))
          function send(type, data = {}) {
            controller.enqueue(Buffer.from('data: ' + JSON.stringify({ type, data }) + '\n\n'))
          }
          send('server.connected')
          const sessionID = 'current'
          send('session.created', { sessionID, agent: 'harness-text' })
          send('session.text.delta', { sessionID, delta: 'A' })
          send('session.text.delta', { sessionID, delta: 'B' })
          send('session.execution.succeeded', { sessionID })
        },
      })
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    })
    const answer = openCodeStream(binary, dir, process.env, 'mock', 'test', user.signal, (event) => {
      if (event.type !== 'content_delta') return
      if (mode === 'cancel') user.abort(Error('manual stop'))
      else t.mock.timers.tick((mode === 'idle' ? 16 : 10) * minute)
    })
    if (mode === 'progress') assert.equal(await answer, 'AB')
    else await assert.rejects(answer, mode === 'idle' ? /15 минут/ : /manual stop/)
  })
}
