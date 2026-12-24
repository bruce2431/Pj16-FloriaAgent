import { randomUUID, type UUID } from 'node:crypto'
import { join } from 'node:path'
import type { WebSocket } from 'ws'
import { findModelProvider } from '../../utils/credentials/pool.js'
import { saveAgentName, saveCustomTitle } from '../../utils/sessionStorage.js'
import {
  cliClients,
  cliPids,
  cliRegisterAt,
  detachTimers,
  persistTurnEndAt,
  pendingBtwRequests,
  pendingSubagentReads,
  pendingSubagentSends,
  persistWebSessions,
  recordSessionModelLaunch,
  sessionActivity,
  sessionDeltaSeq,
  sessionFilesState,
  sessionModels,
  sessionPermissionModes,
  sessionQueues,
  sessionTasks,
  sessionTurnPoints,
  sessionUsageState,
  sockets,
  sseClients,
  sweepStaleMaps,
  turnBeatAt,
  turnEndAt,
  webSessions,
} from '../core/state.js'
import { isPidAlive, normalizeGatewayTasks } from '../core/utils.js'
import { applyPendingModelSwitch } from '../domain/models.js'
import { ensureSseWatches, scheduleSseFlush } from '../domain/sse.js'
import { absorbTurnPoints } from './core/turnPoints.js'
import { notifyCliRegistered } from '../domain/cliRegistration.js'
import {
  spawnWebSession,
  webSessionProjectRoot,
} from '../domain/webSessions.js'
import {
  approvalTrailPush,
  deliverToSession,
  pendingApprovalsDrop,
  pendingApprovalsDropSession,
  pendingApprovalsSet,
} from '../domain/wsBridge.js'
import { broadcast, routeToClient, sendAll, triggerIdleShutdownCheck } from './transport.js'
import { markAlive } from './wsHeartbeat.js'

export function attachCliSocket(ws: WebSocket, sid: string, root: string): void {
        markAlive(ws)
        const prev = cliClients.get(sid)
        if (prev && prev !== ws) {
          console.log(`[gateway] /clients 重复注册顶替旧连接 sid=${sid}（高频出现=同会话双进程乒乓）`)
          try {
            prev.close()
          } catch {
            /* 忽略 */
          }
        }
        cliClients.set(sid, ws)
        ws.send(JSON.stringify({ type: 'registered', session: sid }))
        cliRegisterAt.set(sid, Date.now())
        applyPendingModelSwitch(sid)
        approvalTrailPush('cli-register', sid)
        notifyCliRegistered(sid)
        if (sseClients.size) setImmediate(() => ensureSseWatches(root))
        {
          const s = `data: ${JSON.stringify({ type: 'session-up', session: sid })}\n\n`
          sendAll(sseClients, (c) => {
            c.res.write(s)
          })
        }
        triggerIdleShutdownCheck()

        ws.on('message', (data) => {
          let m: {
            type?: string
            requestId?: string
            toolName?: string
            input?: unknown
            toolUseId?: string
            description?: string
            suggestions?: unknown
            blockedPath?: string
            response?: unknown
            items?: unknown
            tasks?: unknown
            active?: unknown
            pid?: unknown
            seq?: unknown
            anchorSid?: unknown
            messages?: unknown
            toSessionId?: unknown
            from?: unknown
            project?: unknown
            label?: unknown
            live?: unknown
            text?: unknown
            relay?: unknown
            model?: unknown
            usage?: unknown
            context?: unknown
            files?: unknown
            title?: unknown
            pasted?: unknown
            teammates?: unknown
            plugins?: unknown
            shells?: unknown
            newFiles?: unknown
            subagents?: unknown
            agentId?: unknown
            agentType?: unknown
            status?: unknown
            truncated?: unknown
            ok?: unknown
            error?: unknown
            command?: unknown
            stream?: unknown
            data?: unknown
            done?: unknown
            code?: unknown
            interrupted?: unknown
          }
          try {
            m = JSON.parse(data.toString())
          } catch {
            return
          }
          if (m.type === 'cli-hello') {
            sessionDeltaSeq.delete(sid)
            approvalTrailPush('cli-hello', sid, undefined, m.relay === true ? 'relay-on' : 'relay-off')
            if (typeof m.pid === 'number' && m.pid > 0) cliPids.set(sid, m.pid)
            if (typeof m.pid === 'number' && m.pid > 0 && webSessions.has(sid)) {
              const proc = webSessions.get(sid)
              if (proc && proc.pid !== m.pid) {
                proc.pid = m.pid
                persistWebSessions()
              }
            }
            return
          }
          if (m.type === 'queue-state') {
            const items = Array.isArray(m.items)
              ? (m.items as Array<{ content?: unknown; ts?: unknown; from?: unknown }>)
                  .filter((it) => it && typeof it === 'object' && typeof it.content === 'string')
                  .map((it) => {
                    const f = it.from as { sid?: unknown; title?: unknown } | undefined
                    const from =
                      f && typeof f === 'object' && typeof f.title === 'string' && f.title
                        ? {
                            title: f.title.slice(0, 200),
                            ...(typeof f.sid === 'string' && f.sid ? { sid: f.sid.slice(0, 200) } : {}),
                          }
                        : undefined
                    return {
                      content: (it.content as string).slice(0, 2000),
                      ts: typeof it.ts === 'number' ? it.ts : Date.now(),
                      ...(from ? { from } : {}),
                    }
                  })
              : []
            sessionQueues.set(sid, { items, updatedAt: Date.now() })
            sweepStaleMaps()
            const s = `data: ${JSON.stringify({ type: 'queue-state', session: sid, items })}\n\n`
            sendAll(sseClients, (c) => {
              c.res.write(s)
            })
            return
          }
          if (m.type === 'task-state') {
            const tasks = normalizeGatewayTasks(m.tasks)
            sessionTasks.set(sid, { tasks, updatedAt: Date.now() })
            sweepStaleMaps()
            const s = `data: ${JSON.stringify({ type: 'task-state', session: sid, tasks })}\n\n`
            sendAll(sseClients, (c) => {
              c.res.write(s)
            })
            return
          }
          if (m.type === 'usage-state') {
            // 2026-11-28：用量/上下文快照（CLI gatewayUsageSnapshot 算，网关只存转发）。
            // 2026-12-13：老 CLI 不带 turns → 用网关按转录/增量累计的回合点补全组合图数据。
            let usage = m.usage && typeof m.usage === 'object' ? m.usage : null
            const context = m.context && typeof m.context === 'object' ? m.context : null
            if (usage && !Array.isArray((usage as { turns?: unknown }).turns)) {
              const rec = sessionTurnPoints.get(sid)
              if (rec?.points.length) {
                usage = {
                  ...(usage as Record<string, unknown>),
                  turns: rec.points.map(({ turn, tokens, costUsd }) => ({ turn, tokens, costUsd })),
                }
              }
            }
            sessionUsageState.set(sid, { usage, context, updatedAt: Date.now() })
            sweepStaleMaps()
            const s = `data: ${JSON.stringify({ type: 'usage-state', session: sid, usage, context })}\n\n`
            sendAll(sseClients, (c) => {
              c.res.write(s)
            })
            return
          }
          if (m.type === 'files-state') {
            // 2026-11-28：摘要浮层快照（CLI gatewayFilesSnapshot 算，网关不解释字段，只存转发）。
            // 2026-11-30：subagents 为子代理清单，teammates 为组员清单（agentId/name/type/status），转录另行按需拉取。
            const pasted = Array.isArray(m.pasted) ? m.pasted : []
            const newFiles = Array.isArray(m.newFiles) ? m.newFiles.filter((p) => typeof p === 'string' && p) : []
            const teammates = Array.isArray(m.teammates) ? m.teammates : []
            // 2026-12-04 插件列：本回合模型可见的插件/技能命令名（CLI 派生，网关只转发）。
            const plugins = Array.isArray(m.plugins) ? m.plugins.filter((p) => typeof p === 'string' && p) : []
            // 2026-12-06 后台任务列：运行中的本地 shell（CLI 收集 local_bash 运行态，网关只转发）。
            const shells = Array.isArray(m.shells)
              ? m.shells.filter((s) => s && typeof s === 'object' && typeof (s as { taskId?: unknown }).taskId === 'string')
              : []
            // 组员转录以子代理 sidechain 文件落盘（meta.agentType = 组员名、description 空），
            // 网关按组员名剔除，避免同一组员在「子代理」组重复出现（与 CLI 侧过滤同口径）。
            const teammateNames = new Set(
              teammates
                .map((t) => (t && typeof t === 'object' ? (t as { name?: unknown }).name : undefined))
                .filter((n): n is string => typeof n === 'string' && !!n),
            )
            const rawSubagents = Array.isArray(m.subagents) ? m.subagents : []
            const subagents = rawSubagents.filter((a) => {
              if (!a || typeof a !== 'object') return true
              const { agentType, description } = a as { agentType?: unknown; description?: unknown }
              return !(
                typeof agentType === 'string' &&
                teammateNames.has(agentType) &&
                (description === '' || description === undefined)
              )
            })
            sessionFilesState.set(sid, { pasted, newFiles, subagents, teammates, shells, plugins, updatedAt: Date.now() })
            sweepStaleMaps()
            const s = `data: ${JSON.stringify({ type: 'files-state', session: sid, pasted, newFiles, subagents, teammates, shells, plugins })}\n\n`
            sendAll(sseClients, (c) => {
              c.res.write(s)
            })
            return
          }
          if (m.type === 'subagent-transcript-result' && m.requestId) {
            // 2026-11-30：在线 CLI 回执子代理转录 → 唤醒 GET /gateway/subagent 的等待方。
            const pending = pendingSubagentReads.get(m.requestId)
            if (pending) {
              pendingSubagentReads.delete(m.requestId)
              clearTimeout(pending.timer)
              pending.resolve({
                ok: m.ok === true,
                ...(typeof m.agentId === 'string' ? { agentId: m.agentId } : {}),
                ...(typeof m.agentType === 'string' ? { agentType: m.agentType } : {}),
                ...(typeof m.description === 'string' ? { description: m.description } : {}),
                messages: Array.isArray(m.messages) ? m.messages : [],
                truncated: m.truncated === true,
                ...(typeof m.error === 'string' && m.error ? { error: m.error } : {}),
              })
            }
            return
          }
          if (m.type === 'subagent-message-result' && m.requestId) {
            // 2026-12-04：在线 CLI 回执组员插话 → 唤醒 POST /gateway/subagent/message 的等待方。
            const pending = pendingSubagentSends.get(m.requestId)
            if (pending) {
              pendingSubagentSends.delete(m.requestId)
              clearTimeout(pending.timer)
              pending.resolve({
                ok: m.ok === true,
                ...(typeof m.error === 'string' && m.error ? { error: m.error } : {}),
              })
            }
            return
          }
          if (m.type === 'btw-result' && m.requestId) {
            // 2026-12-15：在线 CLI 回执 /btw 侧问回答 → 唤醒 POST /gateway/btw 的等待方。
            const pending = pendingBtwRequests.get(m.requestId)
            if (pending) {
              pendingBtwRequests.delete(m.requestId)
              clearTimeout(pending.timer)
              pending.resolve({
                ok: m.ok === true,
                ...(typeof m.response === 'string' ? { response: m.response } : {}),
                ...(typeof m.error === 'string' && m.error ? { error: m.error } : {}),
              })
            }
            return
          }
          if (m.type === 'spinner-state') {
            const label = typeof m.label === 'string' ? m.label.slice(0, 60) : ''
            if (label) {
              const s = `data: ${JSON.stringify({ type: 'spinner-state', session: sid, label })}\n\n`
              sendAll(sseClients, (c) => {
                c.res.write(s)
              })
            }
            return
          }
          if (m.type === 'compact-state') {
            const s = `data: ${JSON.stringify({ type: 'compact-state', session: sid, active: m.active === true })}\n\n`
            sendAll(sseClients, (c) => {
              c.res.write(s)
            })
            return
          }
          if (m.type === 'retry-state') {
            const s = `data: ${JSON.stringify({ type: 'retry-state', session: sid, active: m.active === true })}\n\n`
            sendAll(sseClients, (c) => {
              c.res.write(s)
            })
            return
          }
          if (m.type === 'turn-state') {
            if (m.live === false) {
              turnEndAt.set(sid, Date.now())
              persistTurnEndAt()
              turnBeatAt.delete(sid)
            }
            const s = `data: ${JSON.stringify({ type: 'turn-state', session: sid, live: m.live === true })}\n\n`
            sendAll(sseClients, (c) => {
              c.res.write(s)
            })
            return
          }
          if (m.type === 'turn-beat') {
            turnBeatAt.set(sid, Date.now())
            const s = `data: ${JSON.stringify({ type: 'turn-beat', session: sid })}\n\n`
            sendAll(sseClients, (c) => {
              c.res.write(s)
            })
            return
          }
          if (m.type === 'stream-text') {
            const text = typeof m.text === 'string' ? m.text.slice(0, 65536) : ''
            const s = `data: ${JSON.stringify({ type: 'stream-text', session: sid, text })}\n\n`
            sendAll(sseClients, (c) => {
              c.res.write(s)
            })
            return
          }
          if (m.type === 'restored') {
            const text = typeof m.text === 'string' ? m.text : ''
            const s = `data: ${JSON.stringify({ type: 'restored', session: sid, text })}\n\n`
            sendAll(sseClients, (c) => {
              c.res.write(s)
            })
            return
          }
          if (m.type === 'session-message') {
            const requestId = typeof m.requestId === 'string' ? m.requestId : ''
            const toSid = typeof m.toSessionId === 'string' ? m.toSessionId : ''
            const text = typeof m.text === 'string' ? m.text : ''
            const reply = (ok: boolean, error?: string): void => {
              if (!requestId) return
              try {
                ws.send(JSON.stringify({ type: 'session-message-result', requestId, ok, ...(error ? { error } : {}) }))
              } catch {
                /* 断开忽略 */
              }
            }
            if (!toSid) reply(false, '缺少目标会话标识')
            else if (!text.trim()) reply(false, '消息内容为空')
            else if (toSid === sid) reply(false, '目标会话就是本会话，未发送')
            else {
              deliverToSession(
                toSid,
                { type: 'session-message', text, from: m.from ?? {} },
                {
                  staged: () => {},
                  resuming: () => {},
                  done: reply,
                },
              )
            }
            return
          }
          if (m.type === 'session-create') {
            const requestId = typeof m.requestId === 'string' ? m.requestId : ''
            const project = typeof m.project === 'string' ? m.project.trim() : ''
            const title = typeof m.title === 'string' ? m.title.trim() : ''
            const text = typeof m.text === 'string' ? m.text : ''
            const modelRaw = typeof m.model === 'string' && m.model.trim() ? m.model.trim() : ''
            const f = m.from as { sid?: unknown; title?: unknown } | undefined
            const from: { sid?: string; title?: string } =
              f && typeof f === 'object' && typeof f.title === 'string' && f.title
                ? {
                    title: f.title.slice(0, 200),
                    ...(typeof f.sid === 'string' && f.sid ? { sid: f.sid.slice(0, 200) } : {}),
                  }
                : {}
            const reply = (ok: boolean, error?: string, newSid?: string): void => {
              if (!requestId) return
              try {
                ws.send(
                  JSON.stringify({
                    type: 'session-message-result',
                    requestId,
                    ok,
                    ...(newSid ? { sessionId: newSid } : {}),
                    ...(error ? { error } : {}),
                  }),
                )
              } catch {
                /* 断开忽略 */
              }
            }
            if (!project) reply(false, '缺少 project：新建会话必须指定项目')
            else if (!title) reply(false, '缺少 title：新建会话必须指定标题')
            else if (title.length > 200) reply(false, 'title 过长（最多 200 字符）')
            else if (!text.trim()) reply(false, '消息内容为空')
            else if (modelRaw && !findModelProvider(modelRaw)) {
              reply(false, `model "${modelRaw}" 不在凭据池任何供应商模型清单中`)
            } else {
              const newSid = randomUUID()
              const createProvider = modelRaw ? findModelProvider(modelRaw) : null
              if (modelRaw && createProvider) recordSessionModelLaunch(newSid, modelRaw, createProvider)
              const cwd = webSessionProjectRoot(project)
              spawnWebSession(
                undefined,
                { cwd, projectLabel: project },
                newSid,
                modelRaw ? { model: modelRaw, ...(createProvider ? { provider: createProvider } : {}) } : undefined,
              )
                .then(async () => {
                  const p = join(cwd, '.claude', 'projects', `${newSid}.jsonl`)
                  try {
                    await saveCustomTitle(newSid as UUID, title, p)
                    await saveAgentName(newSid as UUID, title, p)
                    const routed = routeToClient(newSid, { type: 'rename', sessionId: newSid, title })
                    approvalTrailPush('session-create-named', newSid, undefined, routed ? 'hit' : 'miss')
                    scheduleSseFlush(root)
                  } catch (e) {
                    console.error(`[gateway] session-create: 命名失败 sid=${newSid}`, e)
                    approvalTrailPush('session-create-rename-fail', newSid, undefined, (e as Error)?.message)
                  }
                  deliverToSession(
                    newSid,
                    { type: 'session-message', text, from },
                    {
                      staged: () => {},
                      resuming: () => {},
                      done: (ok, error) => reply(ok, error, ok ? newSid : undefined),
                    },
                  )
                })
                .catch((e: Error) => {
                  console.error(`[gateway] session-create: 创建失败 sid=${newSid}`, e)
                  reply(false, '创建会话失败：' + (e?.message ?? String(e)))
                })
            }
            return
          }
          if (m.type === 'session-delta') {
            const seq = typeof m.seq === 'number' && Number.isInteger(m.seq) && m.seq > 0 ? m.seq : 0
            if (!seq) return
            const last = sessionDeltaSeq.get(sid) ?? 0
            if (seq <= last) return
            sessionDeltaSeq.set(sid, seq)
            const anchorSid = typeof m.anchorSid === 'string' ? m.anchorSid : ''
            if (!anchorSid) return
            const msgs = Array.isArray(m.messages)
              ? m.messages.filter((x) => x && typeof x === 'object').slice(0, 220)
              : []
            absorbTurnPoints(sid, msgs)
            const s = `data: ${JSON.stringify({ type: 'session-delta', session: sid, seq, anchorSid, messages: msgs })}\n\n`
            sendAll(sseClients, (c) => {
              c.res.write(s)
            })
            return
          }
          if (m.type === 'approval-request' && m.requestId) {
            approvalTrailPush('cli-approval-request', sid, m.requestId, m.toolName)
            const approvalMsg = {
              type: 'approval',
              session_id: sid,
              requestId: m.requestId,
              toolName: m.toolName,
              toolUseId: m.toolUseId,
              input: m.input,
              description: m.description,
              suggestions: m.suggestions,
              blockedPath: m.blockedPath,
            }
            pendingApprovalsSet(sid, m.requestId, approvalMsg)
            broadcast(approvalMsg)
            approvalTrailPush('gw-broadcast-approval', sid, m.requestId, `sockets=${sockets.size}`)
            return
          }
          if ((m.type === 'approval-local-resolved' || m.type === 'approval-cancel') && m.requestId) {
            approvalTrailPush('cli-local-resolved-or-cancel', sid, m.requestId, m.type)
            pendingApprovalsDrop(m.requestId)
            broadcast({ type: 'approval-dismiss', session_id: sid, requestId: m.requestId })
            return
          }
          if (m.type === 'approval-processed' && m.requestId) {
            approvalTrailPush('cli-approval-processed', sid, m.requestId)
            pendingApprovalsDrop(m.requestId)
            broadcast({ type: 'approval-confirmed', session_id: sid, requestId: m.requestId })
            approvalTrailPush('gw-approval-confirmed', sid, m.requestId)
            return
          }
        })

        const detach = () => {
          if (cliClients.get(sid) !== ws) return
          cliClients.delete(sid)
          sessionQueues.delete(sid)
          sessionModels.delete(sid)
          sessionPermissionModes.delete(sid)
          sessionTasks.delete(sid)
          sessionUsageState.delete(sid)
          sessionFilesState.delete(sid)
          for (const [requestId, pending] of [...pendingSubagentReads]) {
            if (pending.sid !== sid) continue
            clearTimeout(pending.timer)
            pendingSubagentReads.delete(requestId)
            pending.resolve({ ok: false, error: 'CLI 已断开' })
          }
          for (const [requestId, pending] of [...pendingSubagentSends]) {
            if (pending.sid !== sid) continue
            clearTimeout(pending.timer)
            pendingSubagentSends.delete(requestId)
            pending.resolve({ ok: false, error: 'CLI 已断开' })
          }
          const prevDetach = detachTimers.get(sid)
          if (prevDetach) clearTimeout(prevDetach)
          detachTimers.set(
            sid,
            setTimeout(() => {
              detachTimers.delete(sid)
              if (cliClients.has(sid)) return
              turnBeatAt.delete(sid)
              sessionActivity.delete(sid)
              cliPids.delete(sid)
              pendingApprovalsDropSession(sid)
              const down = `data: ${JSON.stringify({ type: 'activity', session: sid, state: null })}\n\n`
              sendAll(sseClients, (c) => {
                c.res.write(down)
              })
              const wp = webSessions.get(sid)
              if (wp && wp.pid && !isPidAlive(wp.pid)) {
                webSessions.delete(sid)
                persistWebSessions()
                const exited = `data: ${JSON.stringify({ type: 'session-down', session: sid })}\n\n`
                sendAll(sseClients, (c) => {
                  c.res.write(exited)
                })
              }
            }, 3000),
          )
          triggerIdleShutdownCheck()
        }
        ws.on('close', detach)
        ws.on('error', detach)
}
