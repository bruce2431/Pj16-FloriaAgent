import type { Message } from '../../types/message.js'
import { isHumanTurn } from '../../utils/messagePredicates.js'

type Rates = {
  inputTokens: number
  outputTokens: number
  promptCacheReadTokens: number
}

export function isDeepSeekV4(model: string): boolean {
  return /(?:^|\/)deepseek-(?:flash|v4-flash|v4-pro)$/i.test(model)
}

function isRequest(m: Message): boolean {
  if (!isHumanTurn(m) || m.isCompactSummary || m.isVisibleInTranscriptOnly) {
    return false
  }
  const blocks = m.message.content
  return typeof blocks === 'string' || !blocks.some(b => b.type === 'tool_result')
}

// Return a pivot only at a clean task boundary. The two newest human
// requests and all intervening tool calls/results stay verbatim.
export function costCompactPivot(
  messages: readonly Message[],
  model: string,
  now: number,
  rates: Rates,
): number | undefined {
  const current = messages.findLastIndex(m => m.type === 'user' || m.type === 'assistant')
  if (current < 0 || !isRequest(messages[current]!)) return
  let pivot = -1
  let active = 0
  let prefix = 0
  let hits = 0
  let total = 0
  const ids = new Set<string>()
  for (let i = current - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.type === 'system' && m.subtype === 'compact_boundary') return
    if (isRequest(m)) {
      if (!active) return
      if (pivot < 0) pivot = i
      continue
    }
    if (m.type !== 'assistant') continue
    const { id, usage, content } = m.message
    if (!id || !usage || m.isApiErrorMessage || m.message.model !== model) return
    if (ids.has(id)) continue
    ids.add(id)
    const cached = usage.cache_read_input_tokens ?? 0
    const input = usage.input_tokens + cached + (usage.cache_creation_input_tokens ?? 0)
    if (!(input > 0)) return
    if (!active || (pivot >= 0 && !prefix)) {
      if (
        content.some(b => b.type === 'tool_use') ||
        (m.message.stop_reason && m.message.stop_reason !== 'end_turn')
      ) return
      if (!active) {
        // A long idle gap makes a prefix hit on the summary unreliable.
        const age = now - Date.parse(m.timestamp)
        if (!(age >= 0 && age <= 300_000)) return
        active = input + usage.output_tokens
      } else {
        prefix = input + usage.output_tokens
      }
    }
    hits += cached
    total += input
    if (ids.size >= 32 && prefix) break
  }
  if (
    ids.size < 32 ||
    prefix < 200_000 ||
    active < prefix ||
    hits < total * 0.97
  ) return

  // Compare like-for-like per-million rates. Budget 8k summary output,
  // 2k instructions, a cold 50k system/summary/attachments refill and the
  // previous task. A cache miss on the fork still costs real input tokens.
  const { inputTokens: miss, outputTokens: output, promptCacheReadTokens: read } = rates
  if (!(miss > 0 && output > 0 && read > 0 && read <= miss)) return
  const hitRatio = hits / total
  const summary =
    prefix * (read * hitRatio + miss * (1 - hitRatio)) +
    2000 * miss +
    8000 * output
  const refill = (50_000 + active - prefix) * miss
  const saving = 32 * (prefix - 50_000) * read
  return saving > summary + refill ? pivot : undefined
}
