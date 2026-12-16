const assert = require('node:assert/strict')
const test = require('node:test')
const { trackUsage } = require('../src/token-usage.cjs')

function fixture() {
  let now = 0
  const stats = []
  const track = trackUsage(
    (event) => {
      if (event.type === 'token_usage') stats.push(JSON.parse(JSON.stringify(event)))
    },
    () => now
  )
  return {
    stats,
    send(time, type, fields) {
      now = time
      track({ type, ...fields })
    },
  }
}

test('Chat Completions counts usage once and excludes postamble and tool time', () => {
  const { stats, send } = fixture()
  send(0, 'step_start')
  send(800, 'reasoning_delta')
  send(1000, 'tool_call_delta')
  send(5000, 'step_end', { usage: { prompt_tokens: 90, completion_tokens: 20, total_tokens: 110 } })
  send(6000, 'step_start')
  send(9000, 'content_delta')
  send(9001, 'step_end', { usage: { total_tokens: 135 } })
  send(9100, 'step_end')
  assert.deepEqual(stats, [
    { type: 'token_usage', input: 90, output: 20, total: 110, duration: 200 },
    { type: 'token_usage', total: 135 },
    { type: 'token_usage' },
  ])
})

test('OpenCode counts reasoning and cached prompt tokens and uses the stream boundary', () => {
  const { stats, send } = fixture()
  send(0, 'step_start')
  send(800, 'generation_started')
  send(1100, 'content_delta')
  send(1200, 'generation_streamed')
  send(15000, 'step_end', {
    source: 'opencode',
    usage: { input: 30, output: 16, reasoning: 4, cache: { read: 100, write: 20 } },
  })
  assert.deepEqual(stats, [
    {
      type: 'token_usage',
      input: 150,
      output: 20,
      total: 170,
      reasoning: 4,
      cacheRead: 100,
      cacheWrite: 20,
      duration: 400,
    },
  ])
})

test('Chat Completions keeps reasoning and cached token details', () => {
  const { stats, send } = fixture()
  send(0, 'step_start')
  send(100, 'generation_started')
  send(300, 'content_delta')
  send(400, 'step_end', {
    usage: {
      prompt_tokens: 80,
      completion_tokens: 30,
      total_tokens: 110,
      prompt_tokens_details: { cached_tokens: 12 },
      completion_tokens_details: { reasoning_tokens: 7 },
    },
  })
  assert.deepEqual(stats, [
    {
      type: 'token_usage',
      input: 80,
      output: 30,
      total: 110,
      reasoning: 7,
      cacheRead: 12,
      duration: 200,
    },
  ])
})

test('Codex reports differences between snapshots and ignores duplicates', () => {
  const { stats, send } = fixture()
  const first = { inputTokens: 100, outputTokens: 10, totalTokens: 110 }
  send(0, 'step_start')
  send(200, 'content_delta')
  send(300, 'content_delta')
  send(320, 'codex_usage', { usage: first })
  send(350, 'codex_usage', { usage: first })
  send(500, 'step_start')
  send(600, 'content_delta')
  send(601, 'codex_usage', { usage: { inputTokens: 230, outputTokens: 30, totalTokens: 260 } })
  assert.deepEqual(stats, [
    { type: 'token_usage', input: 100, output: 10, total: 110, duration: 100 },
    { type: 'token_usage', input: 130, output: 20, total: 150 },
  ])
})

test('Codex tracks cached input and reasoning output differences', () => {
  const { stats, send } = fixture()
  send(0, 'step_start')
  send(10, 'generation_started')
  send(510, 'content_delta')
  send(520, 'codex_usage', {
    usage: { inputTokens: 90, outputTokens: 12, totalTokens: 102, cachedInputTokens: 30, reasoningOutputTokens: 4 },
  })
  send(800, 'step_start')
  send(810, 'generation_started')
  send(900, 'content_delta')
  send(901, 'codex_usage', {
    usage: { inputTokens: 140, outputTokens: 20, totalTokens: 160, cachedInputTokens: 50, reasoningOutputTokens: 9 },
  })
  assert.deepEqual(stats, [
    {
      type: 'token_usage',
      input: 90,
      output: 12,
      total: 102,
      reasoning: 4,
      cacheRead: 30,
      duration: 500,
    },
    { type: 'token_usage', input: 50, output: 8, total: 58, reasoning: 5, cacheRead: 20, duration: 90 },
  ])
})
