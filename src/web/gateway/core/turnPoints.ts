/**
 * 每回合用量点补全（网关兜底）：老 CLI 的 usage-state 不带 turns 时，按显示消息的
 * DisplayMessage.turnUsage（conversationDisplay 已按用户回合收口）累计每回合 token，
 * 并用与 cost-tracker 相同的 calculateUSDCost 计价。新 CLI 自带 turns 时以 CLI 为准。
 */
import { calculateUSDCost } from '../../../utils/modelCost.js'
import { sessionTurnPoints, type SessionTurnPoint } from '../../core/state.js'

type DisplayLike = {
  turnUsage?: { input?: unknown; cacheRead?: unknown; cacheWrite?: unknown; output?: unknown }
  model?: unknown
  uuid?: unknown
  key?: unknown
}

function pointOf(msg: DisplayLike): { key: string; tokens: number; costUsd: number } | null {
  const tu = msg.turnUsage
  if (!tu || typeof tu !== 'object') return null
  const input = Number(tu.input) || 0
  const cacheRead = Number(tu.cacheRead) || 0
  const cacheWrite = Number(tu.cacheWrite) || 0
  const output = Number(tu.output) || 0
  const tokens = input + cacheRead + cacheWrite + output
  if (tokens <= 0) return null
  const model = typeof msg.model === 'string' ? msg.model : ''
  const costUsd = model
    ? calculateUSDCost(model, {
        input_tokens: input,
        output_tokens: output,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheWrite,
      } as never)
    : 0
  const key =
    typeof msg.uuid === 'string' ? msg.uuid : typeof msg.key === 'string' ? msg.key : ''
  return { key, tokens, costUsd }
}

/** 增量吸收（delta / 全量重建共用）：同 key 覆盖该点，新 key 追加新回合。 */
export function absorbTurnPoints(
  sid: string,
  messages: readonly unknown[],
): SessionTurnPoint[] {
  const rec =
    sessionTurnPoints.get(sid) ??
    ({ points: [], keyIndex: new Map<string, number>(), updatedAt: 0 } as {
      points: Array<SessionTurnPoint & { key?: string }>
      keyIndex: Map<string, number>
      updatedAt: number
    })
  for (const m of messages) {
    const p = pointOf(m as DisplayLike)
    if (!p) continue
    const at = p.key ? rec.keyIndex.get(p.key) : undefined
    if (at !== undefined && rec.points[at]) {
      rec.points[at].tokens = p.tokens
      rec.points[at].costUsd = p.costUsd
      continue
    }
    rec.points.push({
      turn: rec.points.length + 1,
      tokens: p.tokens,
      costUsd: p.costUsd,
      ...(p.key ? { key: p.key } : {}),
    })
    if (p.key) rec.keyIndex.set(p.key, rec.points.length - 1)
  }
  if (rec.points.length > 500) {
    rec.points = rec.points.slice(-500)
    const idx = new Map<string, number>()
    rec.points.forEach((pt, i) => {
      if (pt.key) idx.set(pt.key, i)
    })
    rec.keyIndex = idx
  }
  rec.updatedAt = Date.now()
  sessionTurnPoints.set(sid, rec)
  return rec.points.map(({ turn, tokens, costUsd }) => ({ turn, tokens, costUsd }))
}

/** 全量重建（/gateway/session 读完整转录时）。 */
export function rebuildTurnPoints(
  sid: string,
  messages: readonly unknown[],
): SessionTurnPoint[] {
  sessionTurnPoints.delete(sid)
  return absorbTurnPoints(sid, messages)
}
