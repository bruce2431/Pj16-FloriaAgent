import { expect, test } from 'bun:test'
import { costCompactPivot, isDeepSeekV4 } from '../src/services/compact/deepseekCost'

const rates = { inputTokens: 1, outputTokens: 4, promptCacheReadTokens: 0.02 }
const now = Date.now()
const model = 'deepseek-flash'
function history(input = 250_000, cached = input - 500) {
  const messages: any[] = []
  for (let i = 0; i < 32; i++) {
    messages.push({ type: 'user', message: { content: 'task ' + i } })
    messages.push({
      type: 'assistant', timestamp: new Date(now).toISOString(),
      message: { id: String(i), model, content: [{ type: 'text', text: 'done' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: input - cached, cache_read_input_tokens: cached, output_tokens: 100 } },
    })
  }
  messages.push({ type: 'user', message: { content: 'next' } })
  return messages
}

test('only known V4 models qualify', () => {
  expect(isDeepSeekV4('vendor/DeepSeek-V4-Pro')).toBe(true)
  expect(isDeepSeekV4('not-deepseek-flash')).toBe(false)
  expect(isDeepSeekV4('sonnet')).toBe(false)
})
test('retain the full preceding task, even across tool use', () => {
  const h = history()
  const tool = structuredClone(h[63])
  tool.message.id = 'tool'
  tool.message.stop_reason = 'tool_use'
  tool.message.content = [{ type: 'tool_use' }]
  h.splice(63, 0, tool, { type: 'user', message: { content: [{ type: 'tool_result' }] } })
  expect(costCompactPivot(h, model, now, rates)).toBe(62)
  expect(costCompactPivot(h.slice(0, -2), model, now, rates)).toBeUndefined()
  expect(costCompactPivot(h.slice(0, -1), model, now, rates)).toBeUndefined()
})
test('skip short, stale, low-hit and uneconomic histories', () => {
  expect(costCompactPivot(history(199_000), model, now, rates)).toBeUndefined()
  expect(costCompactPivot(history(), model, now + 301000, rates)).toBeUndefined()
  expect(costCompactPivot(history(300_000, 200_000), model, now, rates)).toBeUndefined()
  expect(costCompactPivot(history(), model, now, { ...rates, outputTokens: 40 })).toBeUndefined()
  const h = history()
  h[63].message.usage.input_tokens += 120_000
  expect(costCompactPivot(h, model, now, rates)).toBeUndefined()
})
test('ignore split responses, unfinished turns, model switches and prior windows', () => {
  const h = history()
  h[1] = h[3]
  expect(costCompactPivot(h, model, now, rates)).toBeUndefined()
  h[1] = history()[1]
  h[63].message.stop_reason = 'tool_use'
  expect(costCompactPivot(h, model, now, rates)).toBeUndefined()
  h[63].message.stop_reason = 'end_turn'
  expect(costCompactPivot(h, 'deepseek-v4-pro', now, rates)).toBeUndefined()
  h[10] = { type: 'system', subtype: 'compact_boundary' }
  expect(costCompactPivot(h, model, now, rates)).toBeUndefined()
})
