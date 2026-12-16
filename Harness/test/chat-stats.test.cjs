const assert = require('node:assert/strict')
const test = require('node:test')
const { summarize, contextLimit } = require('../src/chat-stats.cjs')

test('summarize totals tokens, speed, tools and context usage', () => {
  const messages = [
    { id: 1, role: 'user', text: 'Первый вопрос', run: { events: [] } },
    { id: 2, role: 'assistant', text: 'Ответ' },
    {
      id: 3,
      role: 'user',
      text: 'Второй вопрос',
      run: {
        events: [
          { type: 'token_usage', input: 100, output: 20, total: 120, reasoning: 5, cacheRead: 40, cacheWrite: 2, duration: 400.5 },
          { type: 'tool_call_start', index: 0 },
          { type: 'token_usage', input: 140, output: 30, total: 170, reasoning: 9, cacheRead: 60, duration: 1000.5 },
        ],
      },
    },
    { id: 4, role: 'assistant', text: 'Итог' },
    { id: 5, role: 'error', text: 'Сбой' },
  ]
  const stats = summarize(messages, {
    limit: 1000,
    created: 1000,
    updated: 2000,
    folder: '/tmp/project',
  })
  assert.equal(stats.messages, 5)
  assert.equal(stats.userMessages, 2)
  assert.equal(stats.assistantMessages, 2)
  assert.equal(stats.errorMessages, 1)
  assert.equal(stats.input, 240)
  assert.equal(stats.output, 50)
  assert.equal(stats.total, 290)
  assert.equal(stats.reasoning, 14)
  assert.equal(stats.cacheRead, 100)
  assert.equal(stats.cacheWrite, 2)
  assert.equal(stats.context, 170)
  assert.equal(stats.limit, 1000)
  assert.equal(stats.usagePercent, 17)
  assert.equal(stats.toolCalls, 1)
  assert.equal(stats.generationMs, 1401)
  assert.ok(Math.abs(stats.lastSpeed - 50000 / 1401) < 1e-9)
  assert.ok(Math.abs(stats.averageSpeed - 50000 / 1401) < 1e-9)
  assert.deepEqual(stats.latestRun, {
    input: 240,
    output: 50,
    total: 290,
    reasoning: 14,
    cacheRead: 100,
    cacheWrite: 2,
    tokens: 50,
    duration: 1401,
    toolCalls: 1,
    speed: stats.lastSpeed,
    measured: true,
  })
  assert.equal(stats.created, 1000)
  assert.equal(stats.updated, 2000)
  assert.equal(stats.folder, '/tmp/project')
})

test('summarize reads reasoning and cache details from legacy raw step_end events', () => {
  const messages = [
    {
      id: 1,
      role: 'user',
      text: 'Запрос',
      run: {
        events: [
          { type: 'token_usage', input: 150, output: 20, total: 170 },
          {
            type: 'step_end',
            source: 'opencode',
            usage: { input: 30, output: 16, reasoning: 4, cache: { read: 100, write: 20 } },
          },
          { type: 'tool_call_start', index: 0 },
          { type: 'tool_call_start', index: 1 },
        ],
      },
    },
  ]
  const stats = summarize(messages, { limit: null })
  assert.equal(stats.input, 150)
  assert.equal(stats.output, 20)
  assert.equal(stats.total, 170)
  assert.equal(stats.reasoning, 4)
  assert.equal(stats.cacheRead, 100)
  assert.equal(stats.cacheWrite, 20)
  assert.equal(stats.context, 170)
  assert.equal(stats.lastSpeed, null)
  assert.equal(stats.toolCalls, 2)
})

test('contextLimit recognizes common model families', () => {
  assert.equal(contextLimit('go/deepseek-v4.1-flash'), 1000000)
  assert.equal(contextLimit('gpt-5-codex'), 400000)
  assert.equal(contextLimit('gpt-4.1-mini'), 1047576)
  assert.equal(contextLimit('o3-mini'), 200000)
  assert.equal(contextLimit('claude-sonnet-4'), 200000)
  assert.equal(contextLimit('unknown-model'), null)
  assert.equal(contextLimit(''), null)
})
