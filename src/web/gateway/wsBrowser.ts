import { WebSocket } from 'ws'
import { cliClients, webSessions } from '../core/state.js'
import { cardHolders, pendingCardCalls, sanitizeCaps } from '../domain/cards.js'
import { approvalTrailPush, deliverToSession, pendingApprovalsReplay } from '../domain/wsBridge.js'
import { sendAll } from './transport.js'

function sanitizeInboundImages(
  raw: unknown,
): Array<{ id?: number; content: string; mediaType: string; filename?: string }> {
  if (!Array.isArray(raw)) return []
  const out: Array<{ id?: number; content: string; mediaType: string; filename?: string }> = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const it = item as { id?: unknown; content?: unknown; mediaType?: unknown; filename?: unknown }
    if (typeof it.content !== 'string' || !it.content || it.content.length > 7_000_000) continue
    if (typeof it.mediaType !== 'string' || !/^image\/(png|jpeg|gif|webp)$/i.test(it.mediaType)) continue
    out.push({
      ...(typeof it.id === 'number' && Number.isInteger(it.id) && it.id > 0 ? { id: it.id } : {}),
      content: it.content,
      mediaType: it.mediaType.toLowerCase(),
      ...(typeof it.filename === 'string' && it.filename ? { filename: it.filename.slice(0, 120) } : {}),
    })
  }
  return out
}

/** 带外插件/技能点名：仅收非空短字符串，去重，上限 50。 */
function sanitizeInboundPluginNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (!name || name.length > 200 || /[\n\]]/.test(name)) continue
    out.add(name)
    if (out.size >= 50) break
  }
  return [...out]
}

export function handleWsMessage(ws: WebSocket, raw: string): void {
  let data: {
    type?: string
    text?: string
    requestId?: string
    allowed?: boolean
    sessionId?: string
    toolUseId?: string
    input?: unknown
    answers?: Record<string, string>
    permissions?: unknown
    /** deny 时的拒绝原因/修改意见（计划审批「告诉应该怎么改」） */
    message?: string
    images?: unknown
    /** 带外插件/技能点名（摘要清单）：原样透传给 CLI，不进正文。 */
    plugins?: unknown
    caps?: unknown
    callId?: string
    ok?: boolean
    result?: unknown
    error?: unknown
  }
  try {
    data = JSON.parse(raw)
  } catch {
    return
  }
  switch (data.type) {
    case 'send': {
      const text = data.text ?? ''
      if (!text.trim()) break
      const images = sanitizeInboundImages(data.images)
      const plugins = sanitizeInboundPluginNames(data.plugins)
      const sendPayload = {
        type: 'send',
        text,
        ...(images.length ? { images } : {}),
        ...(plugins.length ? { plugins } : {}),
      }
      if (data.sessionId) {
        const status = (state: string): void => {
          try {
            ws.send(JSON.stringify({ type: 'status', state }))
          } catch {
            /* 断开忽略 */
          }
        }
        deliverToSession(data.sessionId, sendPayload, {
          staged: (spawning) => {
            if (!spawning) status('会话连接恢复中，消息已暂存，CLI 重连后自动补投')
          },
          resuming: () => status('正在恢复会话窗口…'),
          done: (ok, error) => {
            if (!ok) status(error ?? '消息未注入')
          },
        })
        break
      }
      if (cliClients.size) {
        sendAll(cliClients.values(), (c) => c.send(JSON.stringify(sendPayload)))
      } else {
        ws.send(JSON.stringify({ type: 'status', state: '当前无在线 CLI 进程，消息未注入' }))
      }
      break
    }
    case 'interrupt': {
      if (!data.sessionId) {
        ws.send(JSON.stringify({ type: 'status', state: '缺少会话标识，无法打断' }))
        break
      }
      const target = cliClients.get(data.sessionId)
      if (target && target.readyState === WebSocket.OPEN) {
        target.send(JSON.stringify({ type: 'interrupt' }))
      } else {
        ws.send(JSON.stringify({ type: 'status', state: '会话未在线，无法打断' }))
      }
      break
    }
    case 'queue-nudge': {
      if (!data.sessionId) {
        ws.send(JSON.stringify({ type: 'status', state: '缺少会话标识，无法催办' }))
        break
      }
      const target = cliClients.get(data.sessionId)
      if (target && target.readyState === WebSocket.OPEN) {
        target.send(JSON.stringify({ type: 'queue-nudge' }))
      } else {
        ws.send(JSON.stringify({ type: 'status', state: '会话未在线，无法催办' }))
      }
      break
    }
    case 'approve': {
      const target = data.sessionId ? cliClients.get(data.sessionId) : undefined
      if (target && target.readyState === WebSocket.OPEN) {
        approvalTrailPush('floria-approve-routed', data.sessionId, data.requestId, data.allowed === true ? 'allow' : 'deny')
        let qInput: unknown = data.input ?? {}
        if (
          data.input &&
          typeof data.input === 'object' &&
          Array.isArray((data.input as { questions?: unknown }).questions)
        ) {
          qInput = (data.input as { questions: unknown }).questions
        }
        const updatedInput = data.answers ? { questions: qInput, answers: data.answers } : undefined
        // 计划审批「告诉应该怎么改」：deny 可携带用户修改意见，CLI 侧 cancelAndAbort(message) 原样回给模型；
        // 无反馈时沿用既有默认拒绝文案。
        const denyMessage =
          typeof data.message === 'string' && data.message.trim()
            ? data.message
            : '用户拒绝了该工具调用'
        target.send(
          JSON.stringify({
            type: 'approval-response',
            requestId: data.requestId ?? '',
            response:
              data.allowed === true
                ? { behavior: 'allow', updatedInput, updatedPermissions: data.permissions }
                : { behavior: 'deny', message: denyMessage },
          }),
        )
      } else {
        approvalTrailPush('floria-approve-miss', data.sessionId, data.requestId, 'target-not-online')
        ws.send(
          JSON.stringify({
            type: 'status',
            state: data.sessionId ? '目标会话未在线，审批未送达' : 'approve 尚未接入（阶段2）',
          }),
        )
        ws.send(
          JSON.stringify({
            type: 'approval-rejected',
            sessionId: data.sessionId,
            requestId: data.requestId ?? '',
          }),
        )
      }
      break
    }
    case 'subscribe': {
      const sid = data.sessionId ?? ''
      if (!sid) break
      const p = webSessions.get(sid)
      if (p) {
        p.clients.add(ws)
        ws.send(JSON.stringify({ type: 'status', state: '已订阅会话实时流', level: 'info' }))
      } else {
        ws.send(JSON.stringify({ type: 'status', state: 'web 会话进程未运行，未订阅', level: 'info' }))
      }
      pendingApprovalsReplay(ws, sid)
      break
    }
    case 'card-caps': {
      const caps = sanitizeCaps(data.caps)
      if (caps.length) cardHolders.set(ws, { ws, caps, at: Date.now() })
      else cardHolders.delete(ws)
      // 引擎宿主连接不计入活动客户端：避免它单独把网关从空闲回收里拽住。
      if (caps.some((c) => c.kind === 'engine')) (ws as unknown as { __floriaEngineHost?: boolean }).__floriaEngineHost = true
      else delete (ws as unknown as { __floriaEngineHost?: boolean }).__floriaEngineHost
      break
    }
    case 'card-result': {
      const id = typeof data.callId === 'string' ? data.callId : ''
      const p = id ? pendingCardCalls.get(id) : undefined
      if (!p) break
      clearTimeout(p.timer)
      pendingCardCalls.delete(id)
      p.resolve(
        data.ok === false
          ? { kind: 'err', error: String(data.error || '卡片命令失败') }
          : { kind: 'ok', result: data.result },
      )
      break
    }
    case 'ping':
      ws.send(JSON.stringify({ type: 'pong' }))
      break
  }
}
