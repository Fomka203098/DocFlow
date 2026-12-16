const test = require('node:test')
const assert = require('node:assert/strict')
const { activity } = require('../src/activity.cjs')
const { Codex } = require('../src/codex.cjs')
test('Codex reports command and directory before completion without logging stdout', async () => {
  const c = new Codex(process.cwd())
  const events = []
  c.active = { thread: 't', tools: new Map(), notify: (e) => events.push(e) }
  const item = {
    id: 'a',
    type: 'commandExecution',
    cwd: '/project',
    command: "/bin/bash -lc 'cat src/ui.js'",
  }
  for (const method of ['item/started', 'item/completed'])
    await c.receive({ method, params: { threadId: 't', item: { ...item, aggregatedOutput: 'PRIVATE' } } })
  assert.equal(events[1].activity.target, 'cat src/ui.js')
  assert.match(events[1].activity.detail, /project/)
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE/)
})
test('selected tool inputs, sensitive fields and legacy fallback', () => {
  assert.equal(activity('read', '{"filePath":"src/ui.js","offset":40}').target, 'src/ui.js со строки 40')
  assert.equal(activity('grep', { pattern: 'renderRun', path: 'src' }).target, 'renderRun  ·  src')
  assert.equal(activity('fileChange', { changes: [{ path: 'theme.css' }] }).target, 'theme.css')
  assert.equal(
    activity('webfetch', { url: 'https://test.dev/page?key=PRIVATE' }).target,
    'https://test.dev/page'
  )
  assert.doesNotMatch(
    JSON.stringify(activity('run_shell', { command: 'curl -H "Authorization: Bearer PRIVATE"' })),
    /PRIVATE/
  )
  assert.equal(activity('search_chats', { query: 'PRIVATE' }).target, undefined)
  assert.equal(activity('unknown', { data: 'PRIVATE' }), undefined)
})
