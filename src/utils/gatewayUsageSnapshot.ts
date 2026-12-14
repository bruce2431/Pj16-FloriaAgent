/**
 * web 底栏用量/上下文数据源（2026-11-28 下沉：原网关 readSession 从 jsonl 提取上下文占用，
 * 网关只应传输数据）。CLI 在 messages 变化时算一份快照 → /clients WS {type:'usage-state'} →
 * 网关仅存转发 → web 底栏 token 用量胶囊 + 上下文环。
 *
 * 口径：
 * - usage = 会话累计（cost-tracker 累加器，/cost 同源）：total = 未缓存输入 + 缓存读取 + 缓存写入 + 输出，
 *   缓存命中率 = 缓存读取 / 计费输入（dsh StatsPills 契约）。
 * - context = 最近一次 API 调用的真实 usage（input+cacheCreate+cacheRead）÷ 模型窗口；
 *   breakdown 为转录估算（roughTokenCountEstimation，与 api/claude.ts 同口径），fixed = 用量 − 估算和。
 */
import {
  AUTOCOMPACT_BUFFER_TOKENS,
  getEffectiveContextWindowSize,
} from '../services/compact/autoCompact.js'
import { BASH_STDERR_TAG, BASH_STDOUT_TAG } from '../constants/xml.js'
import {
  roughTokenCountEstimation,
  roughTokenCountEstimationForMessage,
} from '../services/tokenEstimation.js'
import {
  formatCost,
  getTotalCacheCreationInputTokens,
  getTotalCacheReadInputTokens,
  getTotalCost,
  getTotalInputTokens,
  getTotalOutputTokens,
  hasUnknownModelCost,
} from '../cost-tracker.js'
import type { Message } from '../types/message.js'
import { getContextWindowForModel } from './context.js'
import { calculateUSDCost } from './modelCost.js'
import { getUsdCnyRate } from './modelPricing.js'
import { getTokenUsage } from './tokens.js'

export type UsageBreakdown = {
  fixed: number
  user: number
  assistant: number
  thinking: number
  toolCall: number
  toolResult: number
  attachment: number
}

/** 会话累计成本（与 /cost 同一来源：cost-tracker 按每次 API 调用的模型+usage 累加） */
export type SessionCostSnapshot = {
  /** 内部计价单位 USD */
  usd: number
  /** 人民币金额；汇率未知时 null（与 /cost 同口径，不硬算） */
  cny: number | null
  /** 展示字符串：¥xx / $xx（formatCost，与 /cost 同口径） */
  label: string
  /** 存在未定价模型（该部分按 0 计，不计入金额） */
  unpriced: boolean
}

/** 单回合消耗：turn = 该 API 响应在会话内的序号（1 起），tokens = 输入 + 缓存 + 输出 */
export type TurnUsagePoint = {
  turn: number
  tokens: number
  /** 该回合计价（USD，与 cost-tracker 同一 calculateUSDCost 口径） */
  costUsd: number
}

export type SessionUsageSnapshot = {
  total: number
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  cacheHit: number | null
  model: string | null
  cost: SessionCostSnapshot
  turns: TurnUsagePoint[]
}

export type ContextSnapshot = {
  usedTokens: number
  contextWindow: number
  percent: number
  model: string
  autoCompactThreshold: number
  usage: { input: number; cacheCreate: number; cacheRead: number; output: number }
  breakdown: UsageBreakdown
  topTools: Array<{ name: string; tokens: number }>
  /** 按工具名拆分的调用/结果 token（转录估算） */
  toolDetail: Array<{ name: string; call: number; result: number }>
  /** 系统提示词 token（CLI 侧按当前 prompt 估算；未就绪时缺省） */
  systemPrompt?: number
  /** 各工具 schema token（CLI 侧按工具定义估算；未就绪时缺省） */
  toolSchemas?: Array<{ name: string; tokens: number }>
  topAttachments: Array<{ name: string; tokens: number }>
}

/** 系统提示与工具 schema 的估算结果（REPL 按 tools/model 异步算一次后写入） */
export type SystemBreakdown = {
  systemPrompt: number
  tools: Array<{ name: string; tokens: number }>
}

let systemBreakdown: SystemBreakdown | null = null

export function setSystemBreakdown(v: SystemBreakdown | null): void {
  systemBreakdown = v
}

type MsgEstimate = {
  breakdown: UsageBreakdown
  tools: Map<string, number>
  toolCalls: Map<string, number>
  toolResults: Map<string, number>
  attachments: Map<string, number>
}

const zeroBreakdown = (): UsageBreakdown => ({
  fixed: 0,
  user: 0,
  assistant: 0,
  thinking: 0,
  toolCall: 0,
  toolResult: 0,
  attachment: 0,
})

function addBlock(b: UsageBreakdown, name: string, tokens: number): void {
  ;(b as Record<string, number>)[name] += tokens
}

// tool_use id → 工具名（tool_result 归属命名）：按时间序累积，跨消息解析。
const toolNames = new Map<string, string>()
// 每条消息的估算结果（消息对象稳定引用：流式只替换末条，历史消息命中缓存）。
const estimateCache = new WeakMap<object, MsgEstimate>()

function estimateContent(
  content: unknown,
  bucket: 'user' | 'assistant' = 'user',
): {
  breakdown: UsageBreakdown
  tools: Map<string, number>
  toolCalls: Map<string, number>
  toolResults: Map<string, number>
} {
  const breakdown = zeroBreakdown()
  const tools = new Map<string, number>()
  const toolCalls = new Map<string, number>()
  const toolResults = new Map<string, number>()
  const addTool = (name: string, tokens: number): void => {
    tools.set(name, (tools.get(name) ?? 0) + tokens)
  }
  const add = (m: Map<string, number>, name: string, tokens: number): void => {
    m.set(name, (m.get(name) ?? 0) + tokens)
  }
  const walk = (c: unknown, bucket: 'user' | 'assistant'): void => {
    if (typeof c === 'string') {
      breakdown[bucket] += roughTokenCountEstimation(c)
      return
    }
    if (!Array.isArray(c)) return
    for (const block of c) {
      if (typeof block === 'string') {
        breakdown[bucket] += roughTokenCountEstimation(block)
        continue
      }
      const b = block as Record<string, unknown>
      const type = typeof b?.type === 'string' ? b.type : ''
      if (type === 'tool_use') {
        const name = typeof b.name === 'string' ? b.name : 'unknown'
        if (typeof b.id === 'string') toolNames.set(b.id, name)
        let input = ''
        try {
          input = JSON.stringify(b.input ?? {})
        } catch {
          input = ''
        }
        const tokens = roughTokenCountEstimation(name + input)
        breakdown.toolCall += tokens
        addTool(name, tokens)
        add(toolCalls, name, tokens)
      } else if (type === 'tool_result') {
        const name =
          typeof b.tool_use_id === 'string' ? (toolNames.get(b.tool_use_id) ?? 'unknown') : 'unknown'
        const tokens = estimateResultTokens(b.content)
        breakdown.toolResult += tokens
        addTool(name, tokens)
        add(toolResults, name, tokens)
      } else if (type === 'thinking') {
        breakdown.thinking += roughTokenCountEstimation(
          typeof b.thinking === 'string' ? b.thinking : '',
        )
      } else if (type === 'redacted_thinking') {
        breakdown.thinking += roughTokenCountEstimation(typeof b.data === 'string' ? b.data : '')
      } else if (type === 'image' || type === 'document') {
        // 与 tokenEstimation.ts 同口径：图像/文档按 2000 估（禁对 base64 计长）。
        breakdown[bucket] += 2000
      } else if (type === 'text') {
        breakdown[bucket] += roughTokenCountEstimation(typeof b.text === 'string' ? b.text : '')
      } else {
        let s = ''
        try {
          s = JSON.stringify(b)
        } catch {
          s = ''
        }
        breakdown[bucket] += roughTokenCountEstimation(s)
      }
    }
  }
  walk(content, bucket)
  return { breakdown, tools, toolCalls, toolResults }
}

function estimateResultTokens(content: unknown): number {
  if (typeof content === 'string') return roughTokenCountEstimation(content)
  if (!Array.isArray(content)) return 0
  let total = 0
  for (const block of content) {
    if (typeof block === 'string') {
      total += roughTokenCountEstimation(block)
      continue
    }
    const b = block as Record<string, unknown>
    if (b?.type === 'text') total += roughTokenCountEstimation(typeof b.text === 'string' ? b.text : '')
    else if (b?.type === 'image' || b?.type === 'document') total += 2000
    else {
      let s = ''
      try {
        s = JSON.stringify(b)
      } catch {
        s = ''
      }
      total += roughTokenCountEstimation(s)
    }
  }
  return total
}

function estimateMessage(m: Message): MsgEstimate {
  const cached = estimateCache.get(m as object)
  if (cached) return cached
  let est: MsgEstimate
  if (m.type === 'attachment') {
    const breakdown = zeroBreakdown()
    const tokens = roughTokenCountEstimationForMessage(m as never)
    breakdown.attachment += tokens
    const attachments = new Map<string, number>()
    const att = (m as { attachment?: { type?: unknown } }).attachment
    attachments.set(typeof att?.type === 'string' ? att.type : 'unknown', tokens)
    est = {
      breakdown,
      tools: new Map(),
      toolCalls: new Map(),
      toolResults: new Map(),
      attachments,
    }
  } else {
    const content = (m as { message?: { content?: unknown } }).message?.content
    const role = m.type === 'user' ? 'user' : 'assistant'
    const { breakdown, tools, toolCalls, toolResults } = estimateContent(content, role)
    est = { breakdown, tools, toolCalls, toolResults, attachments: new Map() }
  }
  estimateCache.set(m as object, est)
  return est
}

function lastModelOf(messages: readonly Message[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { message?: { model?: unknown } } | undefined
    if (!m?.message || !getTokenUsage(messages[i]!)) continue
    return typeof m.message.model === 'string' && m.message.model ? m.message.model : null
  }
  return null
}

/**
 * 会话累计成本：直接取 cost-tracker 的累加器（每次 API 调用按当时的模型+usage 计价，
 * 含官网峰谷分档；恢复会话时由转录按 message.id 去重派生）。绝不在 web 侧重算价格。
 */
export function buildSessionCost(): SessionCostSnapshot {
  const usd = getTotalCost()
  const rate = getUsdCnyRate()
  return {
    usd,
    cny: rate === null ? null : usd * rate,
    label: formatCost(usd),
    unpriced: hasUnknownModelCost(),
  }
}

const MAX_TURN_POINTS = 300

type TurnAttempt = {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  model: string | null
}

/**
 * 回合口径与 conversationDisplay 的 turnUsage 一致：真实用户消息切回合，回合内每次 API 响应
 * 都计入（工具循环会多次调用）；同响应的拆分记录按 message.id 逐字段取最大去重。
 * 流式/末回合在每次快照时即时结算。
 */
function buildTurnUsage(
  messages: readonly Message[],
  fallbackModel: string | null,
): TurnUsagePoint[] {
  const points: TurnUsagePoint[] = []
  let attempts = new Map<string, TurnAttempt>()
  let turn = 0
  let hasStart = false

  const closeTurn = (): void => {
    if (!hasStart) return
    let input = 0
    let cacheRead = 0
    let cacheWrite = 0
    let output = 0
    let costUsd = 0
    for (const a of attempts.values()) {
      input += a.input
      cacheRead += a.cacheRead
      cacheWrite += a.cacheWrite
      output += a.output
      const model = a.model || fallbackModel
      if (model) {
        costUsd += calculateUSDCost(model, {
          input_tokens: a.input,
          output_tokens: a.output,
          cache_read_input_tokens: a.cacheRead,
          cache_creation_input_tokens: a.cacheWrite,
        } as never)
      }
    }
    const tokens = input + cacheRead + cacheWrite + output
    if (tokens > 0) points.push({ turn, tokens, costUsd })
    attempts = new Map()
    hasStart = false
  }

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!
    if (m.type === 'user' && isRealUserMessage(m)) {
      closeTurn()
      turn++
      hasStart = true
      continue
    }
    const u = getTokenUsage(m)
    if (!u) continue
    const meta = (m as { message?: { id?: unknown; model?: unknown }; uuid?: string }).message
    const id = String((meta as { id?: unknown } | undefined)?.id ?? (m as { uuid?: string }).uuid ?? '#' + i)
    const cur = attempts.get(id) ?? {
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      model: null,
    }
    cur.input = Math.max(cur.input, Number(u.input_tokens) || 0)
    cur.cacheRead = Math.max(cur.cacheRead, Number(u.cache_read_input_tokens) || 0)
    cur.cacheWrite = Math.max(cur.cacheWrite, Number(u.cache_creation_input_tokens) || 0)
    cur.output = Math.max(cur.output, Number(u.output_tokens) || 0)
    if (typeof meta?.model === 'string' && meta.model) cur.model = meta.model
    attempts.set(id, cur)
  }
  closeTurn()
  return points.slice(-MAX_TURN_POINTS)
}

/** 真实用户输入才切回合：tool_result 回填、!bash 输出、injected 引导都是回合内记录 */
function isRealUserMessage(m: Message): boolean {
  if ((m as { injected?: boolean }).injected === true) return false
  const content = (m as { message?: { content?: unknown } }).message?.content
  if (Array.isArray(content)) {
    if (content.some((b) => (b as { type?: string })?.type === 'tool_result')) return false
    const isBashOutput = content.some((b) => {
      const t = (b as { type?: string; text?: unknown })
      return (
        t?.type === 'text' &&
        typeof t.text === 'string' &&
        (t.text.trimStart().startsWith(`<${BASH_STDOUT_TAG}>`) ||
          t.text.trimStart().startsWith(`<${BASH_STDERR_TAG}>`))
      )
    })
    if (isBashOutput) return false
  }
  return true
}

export function buildSessionUsage(
  model: string | null,
  messages: readonly Message[] = [],
): SessionUsageSnapshot {
  const input = getTotalInputTokens()
  const cacheRead = getTotalCacheReadInputTokens()
  const cacheWrite = getTotalCacheCreationInputTokens()
  const output = getTotalOutputTokens()
  const billedInput = input + cacheRead + cacheWrite
  return {
    total: billedInput + output,
    input,
    cacheRead,
    cacheWrite,
    output,
    cacheHit: billedInput > 0 ? Math.round((cacheRead / billedInput) * 1000) / 10 : null,
    model,
    cost: buildSessionCost(),
    turns: buildTurnUsage(messages, model),
  }
}

function buildContext(messages: readonly Message[], fallbackModel: string): ContextSnapshot | null {
  let usage: ReturnType<typeof getTokenUsage>
  let model = ''
  let index = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    const u = getTokenUsage(messages[i]!)
    if (!u) continue
    usage = u
    index = i
    break
  }
  if (!usage) return null
  const last = messages[index] as { message?: { model?: unknown } } | undefined
  if (typeof last?.message?.model === 'string' && last.message.model) model = last.message.model
  if (!model) model = fallbackModel
  if (!model) return null
  const contextWindow = getContextWindowForModel(model)
  if (!contextWindow) return null

  const input = Number(usage.input_tokens) || 0
  const cacheCreate = Number(usage.cache_creation_input_tokens) || 0
  const cacheRead = Number(usage.cache_read_input_tokens) || 0
  const usedTokens = input + cacheCreate + cacheRead
  if (!usedTokens) return null
  const percent = Math.min(100, Math.round((usedTokens / contextWindow) * 100))

  const breakdown = zeroBreakdown()
  const tools = new Map<string, number>()
  const toolCalls = new Map<string, number>()
  const toolResults = new Map<string, number>()
  const attachments = new Map<string, number>()
  const addTo = (m: Map<string, number>, k: string, v: number): void => {
    m.set(k, (m.get(k) ?? 0) + v)
  }
  for (const m of messages) {
    const est = estimateMessage(m)
    for (const key of Object.keys(breakdown) as Array<keyof UsageBreakdown>) {
      breakdown[key] += est.breakdown[key]
    }
    for (const [k, v] of est.tools) addTo(tools, k, v)
    for (const [k, v] of est.toolCalls) addTo(toolCalls, k, v)
    for (const [k, v] of est.toolResults) addTo(toolResults, k, v)
    for (const [k, v] of est.attachments) addTo(attachments, k, v)
  }
  const estimated =
    breakdown.user +
    breakdown.assistant +
    breakdown.thinking +
    breakdown.toolCall +
    breakdown.toolResult +
    breakdown.attachment
  const sb = systemBreakdown
  const systemPromptTokens = sb ? sb.systemPrompt : 0
  const toolSchemas = sb
    ? sb.tools.filter((t) => t.tokens > 0).sort((a, b) => b.tokens - a.tokens)
    : []
  const toolSchemaTotal = toolSchemas.reduce((sum, t) => sum + t.tokens, 0)
  breakdown.fixed = Math.max(0, usedTokens - estimated - systemPromptTokens - toolSchemaTotal)

  const top = (m: Map<string, number>): Array<{ name: string; tokens: number }> =>
    [...m.entries()]
      .filter(([, tokens]) => tokens > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([name, tokens]) => ({ name, tokens }))

  const autoCompactThreshold = Math.min(
    contextWindow,
    Math.max(0, getEffectiveContextWindowSize(model) - AUTOCOMPACT_BUFFER_TOKENS),
  )

  return {
    usedTokens,
    contextWindow,
    percent,
    model,
    autoCompactThreshold,
    usage: {
      input,
      cacheCreate,
      cacheRead,
      output: Number(usage.output_tokens) || 0,
    },
    breakdown,
    systemPrompt: systemPromptTokens,
    toolSchemas,
    topTools: top(tools),
    toolDetail: [...tools.entries()]
      .map(([name, tokens]) => ({
        name,
        call: toolCalls.get(name) ?? 0,
        result: toolResults.get(name) ?? 0,
        tokens,
      }))
      .filter((t) => t.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 10)
      .map(({ name, call, result }) => ({ name, call, result })),
    topAttachments: top(attachments),
  }
}

export function buildUsageState(
  messages: readonly Message[],
  fallbackModel: string,
  /** 全量历史（REPL 渲染态 messages 只保留尾部窗口，回合图需全量才能覆盖整段会话） */
  historyMessages?: readonly Message[],
): { usage: SessionUsageSnapshot; context: ContextSnapshot | null } {
  const model = lastModelOf(messages) ?? (fallbackModel || null)
  return {
    usage: buildSessionUsage(model, historyMessages ?? messages),
    context: buildContext(messages, fallbackModel),
  }
}
