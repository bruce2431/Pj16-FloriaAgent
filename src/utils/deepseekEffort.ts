import type { Message } from '../types/message.js'
import { isHumanTurn } from './messagePredicates.js'

// Match the complete request, never infer simplicity from length alone.
// Keep the narrow grammar in sync with runtime/src/deepseek_effort.rs.
const file = String.raw`(?:[a-zA-Z]:)?[a-zA-Z0-9_./\\-]{1,110}\.[a-zA-Z0-9]{1,10}`
const key = String.raw`([a-zA-Z_][a-zA-Z0-9_.-]{0,60})`
const line = String.raw`([1-9][0-9]{0,5})`
const patterns = [
  `(?:请)?(?:只读[。，, ]*)?(?:帮我)?(?:查看|获取|读取|查一下|查找|输出|显示|返回|只返回|只输出|打印)(?:一下)? *${file} *(?:中|里|的)? *(?:第 *${line} *行(?:的内容|内容)?|${key} *(?:的值|字段的值|配置值))(?:[，,。 ]*(?:只返回|只输出|仅返回|仅输出)(?:原文|该行|这一行|值|结果|内容))?`,
  `(?:please +)?(?:read|show|print|return|get|display) +(?:line +${line} +(?:of|in|from) +${file}|(?:the +)?value +of +${key} +(?:in|from) +${file})(?:,? +(?:return |print )?(?:only the (?:line|value)|(?:line|value) only))?`,
  `(?:请)?(?:只回复|原样回复|仅回复|只输出|原样输出|只返回) *[：:]? *(?:OK|[A-Za-z0-9_]{1,24}-[A-Za-z0-9_-]{1,24})`,
  `(?:please +)?(?:reply with|respond with|output|return) +(?:only|exactly) +(?:OK|[A-Za-z0-9_]{1,24}-[A-Za-z0-9_-]{1,24})`,
]
const simpleRequest = new RegExp('^(?:' + patterns.join('|') + ')[.。]?$', 'i')

// Project the same hint on every replay of a matching human message. Changing
// the system prompt or dropping the hint after a tool call breaks the prefix.
export function withDeepSeekLookupHints(
  messages: Message[],
  tools: readonly { name: string }[],
): Message[] {
  const canRead = tools.some(t => t.name === 'Read')
  const canSearch = tools.some(t => t.name === 'Grep')
  if (!canRead && !canSearch) return messages
  return messages.map(m => {
    if (!isHumanTurn(m) || m.isCompactSummary || m.isVisibleInTranscriptOnly) return m
    const content = m.message.content
    const text = typeof content === 'string' ? content :
      content.length === 1 && content[0]?.type === 'text' ? content[0].text : ''
    if (!text || text.length > 200) return m
    const match = simpleRequest.exec(text.trim())
    if (!match) return m
    const [, zhLine, zhKey, enLine, enKey] = match
    const hint = canRead && (zhLine || enLine)
      ? `Use Read directly with offset=${zhLine || enLine}, limit=1.`
      : canSearch && (zhKey || enKey)
        ? 'Use Grep directly with path set to the file, pattern set to the key and output_mode="content".'
        : undefined
    if (!hint) return m
    const reminder = `<system-reminder>Resolve the given path against cwd without a preliminary Glob. ${hint} Check further only if needed.</system-reminder>`
    const blocks = typeof content === 'string' ? [{ type: 'text' as const, text }] : content
    return { ...m, message: { ...m.message, content: [...blocks, { type: 'text' as const, text: reminder }] } }
  })
}

export function isSimpleDeepSeekTurn(messages: readonly Message[]): boolean {
  // Walk one read and an optional preceding path lookup in reverse.
  // Keep effort stable for this sequence to avoid losing the cached prefix.
  let sawRead = false
  let sawGlob = false
  let resultId: string | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.type === 'progress') continue
    if (m.type === 'attachment') {
      if (m.attachment.type === 'queued_command') return false
      continue
    }
    if (m.type === 'assistant') {
      if (m.isApiErrorMessage || (!resultId && !sawGlob && !sawRead)) return false
      for (const block of m.message.content) {
        if (block.type === 'thinking' || block.type === 'text') continue
        if (block.type !== 'tool_use' || block.id !== resultId) return false
        if (block.name === 'Glob' && !sawGlob) sawGlob = true
        else if ((block.name === 'Read' || block.name === 'Grep') && !sawRead && !sawGlob) {
          sawRead = true
        } else return false
        resultId = undefined
      }
      continue
    }
    if (m.type !== 'user' || m.isMeta || m.isCompactSummary) return false
    const content = m.message.content
    const only = Array.isArray(content) && content.length === 1 ? content[0] : undefined
    if (only?.type === 'tool_result') {
      if (
        sawGlob || resultId || only.is_error || typeof only.content !== 'string' ||
        !only.content.trim() || Buffer.byteLength(only.content) > 8192
      ) return false
      resultId = only.tool_use_id
      continue
    }
    if (!isHumanTurn(m) || resultId) return false
    const text =
      typeof content === 'string' ? content : only?.type === 'text' ? only.text : ''
    if (text.length > 200 || !simpleRequest.test(text.trim())) return false
    for (let j = i - 1; j >= 0; j--) {
      const prior = messages[j]!
      if (prior.type !== 'assistant') continue
      const u = prior.message.usage
      if (!u) return false
      const size = u.input_tokens + u.output_tokens +
        (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
      return size > 0 && size < 8192
    }
    return true
  }
  return false
}
