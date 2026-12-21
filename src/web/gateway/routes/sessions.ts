import type { UUID } from 'node:crypto'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { findModelProvider, getGlobalActiveModel, isModelInProvider } from '../../../utils/credentials/pool.js'
import { modelSupportsVision } from '../../../utils/model/vision.js'
import { saveAgentName, saveCustomTitle } from '../../../utils/sessionStorage.js'
import { rebuildTurnPoints } from '../core/turnPoints.js'
import {
  cliClients,
  conversationDisplays,
  pendingBtwRequests,
  pendingModelSwitch,
  pendingSubagentReads,
  normalizePermissionMode,
  pendingSubagentSends,
  recordSessionModelLaunch,
  sessionActivity,
  sessionDeltaSeq,
  sessionEfforts,
  sessionFilesState,
  sessionModelLaunch,
  sessionModels,
  sessionPermissionModes,
  sessionQueues,
  sessionTasks,
  sessionTerminals,
  sessionUsageState,
  sseClients,
  sweepStaleMaps,
  type TerminalSessionState,
} from '../../core/state.js'
import { routeToClient, sendAll } from '../transport.js'
import {
  isPidAlive,
  readReportBody,
  sendError,
  sendJson,
  sendReportBodyError,
} from '../../core/utils.js'
import {
  decodeSessionPath,
  listSessions,
  mergeDisplayMessages,
  readSession,
} from '../../domain/sessions.js'
import { scheduleSseFlush } from '../../domain/sse.js'
import {
  gracefulStopCli,
  pendingDeliveries,
  sessionProjectRootOf,
  spawnWebSession,
  stopWebSession,
  webSessionProjectRoot,
} from '../../domain/webSessions.js'
import { approvalTrailPush } from '../../domain/wsBridge.js'
import type { RouteContext } from './types.js'

const TERM_TEXT_CAP = 262144

function terminalBaseCwd(sid: string): string {
  return sessionActivity.get(sid)?.cwd || webSessionProjectRoot(sessionProjectRootOf(sid)?.projectLabel)
}

export async function handleSessionRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, url, root } = ctx

  if (req.method === 'GET' && url.pathname === '/gateway/sessions') {
    try {
      sendJson(res, 200, await listSessions(root))
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/wsession') {
    try {
      const parsed = await readReportBody(req)
      const resume =
        typeof parsed.resume === 'string' && parsed.resume.trim() ? parsed.resume.trim() : undefined
      const project =
        typeof parsed.project === 'string' && parsed.project.trim() ? parsed.project.trim() : undefined
      let launchModel: string | undefined
      let launchProvider: string | undefined
      if (typeof parsed.model === 'string' && parsed.model.trim()) {
        const m = parsed.model.trim()
        const preferred =
          typeof parsed.provider === 'string' && parsed.provider.trim() ? parsed.provider.trim() : undefined
        if (preferred !== undefined) {
          if (!isModelInProvider(preferred, m)) {
            sendJson(res, 400, { error: `供应商 "${preferred}" 不存在或其模型清单不含 "${m}"` })
            return true
          }
          launchProvider = preferred
        } else if (!findModelProvider(m)) {
          sendJson(res, 400, { error: `model "${m}" 不在凭据池任何供应商模型清单中` })
          return true
        }
        launchModel = m
      }
      const sid = resume ?? randomUUID()
      // 首页选的权限模式（外部集）：校验后随 spawn 落 --permission-mode 启动参数并记录会话模式镜像。
      const launchPermissionMode = normalizePermissionMode(parsed.permissionMode)
      if (launchModel) recordSessionModelLaunch(sid, launchModel, launchProvider)
      if (launchPermissionMode) sessionPermissionModes.set(sid, { mode: launchPermissionMode, updatedAt: Date.now() })
      spawnWebSession(
        resume,
        project,
        sid,
        launchModel || launchPermissionMode
          ? {
              ...(launchModel ? { model: launchModel, provider: launchProvider } : {}),
              ...(launchPermissionMode ? { permissionMode: launchPermissionMode } : {}),
            }
          : undefined,
      ).catch((e) => {
        console.error(`[gateway] wsession: 后台启动失败 sid=${sid}`, e)
        pendingDeliveries.delete(sid)
        const s = `data: ${JSON.stringify({ type: 'ws-failed', session: sid, error: e?.message ?? String(e) })}\n\n`
        sendAll(sseClients, (c) => {
          c.res.write(s)
        })
      })
      let projLabel = project
      if (resume && !projLabel) projLabel = sessionProjectRootOf(resume)?.projectLabel
      const projRoot = webSessionProjectRoot(projLabel)
      const id = Buffer.from(join(projRoot, '.claude', 'projects', `${sid}.jsonl`)).toString('base64url')
      sendJson(res, 200, { id, hash: sid, resumed: !!resume, project: project ?? null, cwd: projRoot })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/wsession/stop') {
    try {
      const parsed = await readReportBody(req)
      const id = typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : ''
      let ok = id ? stopWebSession(id) : false
      if (!ok && id) {
        const act = sessionActivity.get(id)
        if (act && act.pid && isPidAlive(act.pid)) {
          gracefulStopCli(id, act.pid)
          sessionActivity.delete(id)
          ok = true
        }
      }
      sendJson(res, 200, { ok })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/session/rename') {
    try {
      const parsed = await readReportBody(req)
      const id = typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : ''
      const title = typeof parsed.title === 'string' ? parsed.title.trim() : ''
      if (!id || !title) {
        sendJson(res, 400, { error: 'id 与 title 必填' })
        return true
      }
      if (title.length > 200) {
        sendJson(res, 400, { error: '标题过长（最多 200 字符）' })
        return true
      }
      const { path: p, uuid } = decodeSessionPath(id, root)
      if (!existsSync(p)) {
        sendJson(res, 404, { error: 'session not found' })
        return true
      }
      await saveCustomTitle(uuid as UUID, title, p)
      await saveAgentName(uuid as UUID, title, p)
      const routed = routeToClient(uuid, { type: 'rename', sessionId: uuid, title })
      approvalTrailPush('rename-routed', uuid, undefined, routed ? 'hit' : 'miss')
      scheduleSseFlush(root)
      sendJson(res, 200, { ok: true, title })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  // 2026-11-30 子代理转录按需拉取：web 点开摘要浮层某条子代理 → 网关转发给该会话的在线 CLI，
  // CLI 读 subagents/** 落盘转录并回执（同 conversationDisplay 投影）。不推送、不落网关缓存。
  if (req.method === 'GET' && url.pathname === '/gateway/subagent') {
    const sid = (url.searchParams.get('session') || '').trim()
    const agentId = (url.searchParams.get('agent') || '').trim()
    // 组员 agentId 形如 name@team，放行 @（仍禁路径分隔符）。
    if (!sid || !/^[A-Za-z0-9_@.-]{1,120}$/.test(agentId)) {
      sendJson(res, 400, { error: 'session 与合法的 agent 必填' })
      return true
    }
    const cli = cliClients.get(sid)
    if (!cli || cli.readyState !== 1) {
      sendJson(res, 409, { error: '会话离线，无法读取子代理转录' })
      return true
    }
    const requestId = randomUUID()
    const reply = await new Promise<{
      ok: boolean
      agentId?: string
      agentType?: string
      description?: string
      messages?: unknown[]
      truncated?: boolean
      error?: string
    }>(
      (resolve) => {
        const timer = setTimeout(() => {
          pendingSubagentReads.delete(requestId)
          resolve({ ok: false, error: '子代理转录读取超时' })
        }, 5000)
        pendingSubagentReads.set(requestId, { sid, resolve, timer })
        try {
          cli.send(JSON.stringify({ type: 'subagent-transcript-request', requestId, agentId }))
        } catch {
          clearTimeout(timer)
          pendingSubagentReads.delete(requestId)
          resolve({ ok: false, error: '会话连接已断开' })
        }
      },
    )
    if (!reply.ok) {
      const timeout = reply.error === '子代理转录读取超时'
      sendJson(res, timeout ? 504 : 404, { error: reply.error || '子代理转录不可用' })
      return true
    }
    // 元数据：CLI 从 .meta.json 读 agentType/description；status 以该会话最新 files-state 为准，
    // 找不到该条（如清单已滚动）回落 unknown，不臆断为 completed。
    const fsState = sessionFilesState.get(sid)
    type AgentMeta = { agentId?: unknown; agentType?: unknown; description?: unknown; status?: unknown; name?: unknown }
    const metaList = [
      ...(Array.isArray(fsState?.subagents) ? fsState.subagents : []),
      ...(Array.isArray(fsState?.teammates) ? fsState.teammates : []),
    ]
    const meta = metaList.find(
      (a): a is AgentMeta => !!a && typeof a === 'object' && (a as AgentMeta).agentId === agentId,
    )
    const status = typeof meta?.status === 'string' && meta.status ? meta.status : 'unknown'
    const agentType =
      reply.agentType || (typeof meta?.agentType === 'string' && meta.agentType ? meta.agentType : 'general-purpose')
    const description =
      reply.description ||
      (typeof meta?.description === 'string' && meta.description
        ? meta.description
        : typeof meta?.name === 'string'
          ? meta.name
          : '')
    sendJson(res, 200, {
      agentId: reply.agentId || agentId,
      agentType,
      description,
      status,
      messages: reply.messages ?? [],
      truncated: reply.truncated === true,
    })
    return true
  }

  // 2026-12-04 组员插话：web 侧栏卡片输入栏 → 网关按会话转发给在线 CLI → 注入组员 pending 队列。
  // 注入消息在 CLI 侧带 injected 标记，转录投影折进「已处理」（与主会话引导消息同形态）。
  if (req.method === 'POST' && url.pathname === '/gateway/subagent/message') {
    try {
      const body = await readReportBody(req)
      const sid = typeof body.session === 'string' ? body.session.trim() : ''
      const agentId = typeof body.agent === 'string' ? body.agent.trim() : ''
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      if (!sid || !/^[A-Za-z0-9_@.-]{1,120}$/.test(agentId) || !text) {
        sendJson(res, 400, { error: 'session、agent 与非空消息必填' })
        return true
      }
      if (text.length > 8000) {
        sendJson(res, 400, { error: '消息过长（上限 8000 字）' })
        return true
      }
      const cli = cliClients.get(sid)
      if (!cli || cli.readyState !== 1) {
        sendJson(res, 409, { error: '会话离线，无法插话' })
        return true
      }
      const requestId = randomUUID()
      const reply = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
        const timer = setTimeout(() => {
          pendingSubagentSends.delete(requestId)
          resolve({ ok: false, error: '插话投递超时' })
        }, 5000)
        pendingSubagentSends.set(requestId, { sid, resolve, timer })
        try {
          cli.send(JSON.stringify({ type: 'subagent-message-request', requestId, agentId, text }))
        } catch {
          clearTimeout(timer)
          pendingSubagentSends.delete(requestId)
          resolve({ ok: false, error: '会话连接已断开' })
        }
      })
      if (!reply.ok) {
        sendJson(res, reply.error === '插话投递超时' ? 504 : 409, { error: reply.error || '插话失败' })
        return true
      }
      sendJson(res, 200, { ok: true })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  // web /btw 侧问（2026-12-15）：网关按会话转发给在线 CLI → CLI runSideQuestion 回答
  // （与 CLI /btw 同源：不进主对话、不打断主循环）→ btw-result 回执本等待方。
  if (req.method === 'POST' && url.pathname === '/gateway/btw') {
    try {
      const body = await readReportBody(req)
      const sid = typeof body.session === 'string' ? body.session.trim() : ''
      const question = typeof body.question === 'string' ? body.question.trim() : ''
      if (!sid || !question) {
        sendJson(res, 400, { error: 'session 与 question 必填' })
        return true
      }
      if (question.length > 8000) {
        sendJson(res, 400, { error: '问题过长（上限 8000 字）' })
        return true
      }
      const cli = cliClients.get(sid)
      if (!cli || cli.readyState !== 1) {
        sendJson(res, 409, { error: '会话离线，无法侧问' })
        return true
      }
      const requestId = randomUUID()
      const reply = await new Promise<{ ok: boolean; response?: string; error?: string }>((resolve) => {
        const timer = setTimeout(() => {
          pendingBtwRequests.delete(requestId)
          resolve({ ok: false, error: '侧问超时' })
        }, 120_000)
        pendingBtwRequests.set(requestId, { sid, resolve, timer })
        try {
          cli.send(JSON.stringify({ type: 'btw-request', requestId, question }))
        } catch {
          clearTimeout(timer)
          pendingBtwRequests.delete(requestId)
          resolve({ ok: false, error: '会话连接已断开' })
        }
      })
      if (!reply.ok) {
        sendJson(res, reply.error === '侧问超时' ? 504 : 502, { error: reply.error || '侧问失败' })
        return true
      }
      sendJson(res, 200, { ok: true, response: reply.response || '' })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  // CLI `!命令` 结果上报（2026-12-19）：会话 CLI 在跑 `!` 时上报 start/end，写入 sessionTerminals
  // 供侧栏终端标签页轮询展示（替代原 web 消息流终端块）。
  if (req.method === 'POST' && url.pathname === '/gateway/terminal/report') {
    try {
      const body = await readReportBody(req)
      const sid = typeof body.session === 'string' ? body.session.trim() : ''
      const command = typeof body.command === 'string' ? body.command : ''
      if (!sid || !command.trim()) {
        sendJson(res, 400, { error: 'session 与 command 必填' })
        return true
      }
      const cwd = typeof body.cwd === 'string' && body.cwd ? body.cwd : ''
      if (body.phase !== 'end') {
        const cur = sessionTerminals.get(sid)
        // 终端页 POST /gateway/terminal 已建好占位条目（同命令 running）：复用其 requestId。
        if (cur && cur.running && cur.command === command) {
          sendJson(res, 200, { ok: true, requestId: cur.requestId })
          return true
        }
        const requestId = randomUUID()
        sessionTerminals.set(sid, {
          requestId,
          command,
          text: '',
          running: true,
          exitCode: null,
          interrupted: false,
          cwd: cwd || cur?.cwd || terminalBaseCwd(sid),
          updatedAt: Date.now(),
        })
        sendJson(res, 200, { ok: true, requestId })
        return true
      }
      const rid = typeof body.requestId === 'string' && body.requestId ? body.requestId : ''
      const cur = sessionTerminals.get(sid)
      const target = rid && cur && cur.requestId === rid ? cur : null
      const entry: TerminalSessionState =
        target ??
        { requestId: rid || randomUUID(), command, text: '', running: true, exitCode: null, interrupted: false,
          cwd: cwd || cur?.cwd || terminalBaseCwd(sid), updatedAt: Date.now() }
      const stdout = typeof body.stdout === 'string' ? body.stdout : ''
      const stderr = typeof body.stderr === 'string' ? body.stderr : ''
      let text = stdout + (stderr && stdout && !stdout.endsWith('\n') ? '\n' : '') + stderr
      if (text.length > TERM_TEXT_CAP) text = '…（前段输出已截断）\n' + text.slice(-TERM_TEXT_CAP)
      entry.text = text
      entry.running = false
      entry.exitCode = typeof body.exitCode === 'number' ? body.exitCode : null
      entry.interrupted = body.interrupted === true
      if (cwd) entry.cwd = cwd
      entry.updatedAt = Date.now()
      sessionTerminals.set(sid, entry)
      sendJson(res, 200, { ok: true, requestId: entry.requestId })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  // web 终端标签页（2026-12-19）：侧栏终端页命令等同 CLI `!命令` —— 路由到会话 CLI 以 bash 模式执行
  // （CLI 界面可见；输出经 /gateway/terminal/report 回写 sessionTerminals，不进 web 消息流）。
  if (req.method === 'GET' && url.pathname === '/gateway/terminal') {
    const sid = (url.searchParams.get('session') || '').trim()
    if (!sid) {
      sendJson(res, 400, { error: '缺少 session' })
      return true
    }
    const term = sessionTerminals.get(sid)
    sendJson(res, 200, {
      session: sid,
      requestId: term?.requestId ?? '',
      command: term?.command ?? '',
      text: term?.text ?? '',
      running: term?.running ?? false,
      exitCode: term?.exitCode ?? null,
      interrupted: term?.interrupted ?? false,
      cwd: term?.cwd || terminalBaseCwd(sid),
      updatedAt: term?.updatedAt ?? 0,
    })
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/terminal') {
    try {
      const body = await readReportBody(req)
      const sid = typeof body.session === 'string' ? body.session.trim() : ''
      const command = typeof body.command === 'string' ? body.command : ''
      if (!sid || !command.trim()) {
        sendJson(res, 400, { error: 'session 与 command 必填' })
        return true
      }
      if (command.length > 8000) {
        sendJson(res, 400, { error: '命令过长（上限 8000 字）' })
        return true
      }
      const prev = sessionTerminals.get(sid)
      if (prev?.running) {
        sendJson(res, 409, { error: '终端已有命令在运行' })
        return true
      }
      if (!routeToClient(sid, { type: 'terminal-exec', text: command })) {
        sendJson(res, 409, { error: '会话离线，无法在终端执行' })
        return true
      }
      const requestId = randomUUID()
      const knownCwd = prev?.cwd || terminalBaseCwd(sid)
      sessionTerminals.set(sid, {
        requestId,
        command,
        text: '',
        running: true,
        exitCode: null,
        interrupted: false,
        cwd: knownCwd,
        updatedAt: Date.now(),
      })
      sendJson(res, 200, { ok: true, requestId, cwd: knownCwd })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/terminal/stop') {
    try {
      const body = await readReportBody(req)
      const sid = typeof body.session === 'string' ? body.session.trim() : ''
      if (!sid) {
        sendJson(res, 400, { error: '缺少 session' })
        return true
      }
      routeToClient(sid, { type: 'interrupt' })
      sendJson(res, 200, { ok: true })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'GET' && url.pathname === '/gateway/session') {
    const id = url.searchParams.get('id')
    if (!id) {
      sendJson(res, 400, { error: 'missing id' })
      return true
    }
    try {
      const { uuid } = decodeSessionPath(id, root)
      const data: Record<string, unknown> = { ...readSession(id, root) }
      const disp = conversationDisplays.get(uuid)
      if (disp && Array.isArray(disp.messages) && disp.messages.length) {
        data.messages = mergeDisplayMessages(data.messages as never, disp.messages as never)
        data.display = data.messages
      }
      const sm = sessionModels.get(uuid)
      data.model = sm?.model ?? sessionModelLaunch.get(uuid)?.model ?? getGlobalActiveModel() ?? null
      data.modelTs = sm?.updatedAt ?? null
      const se = sessionEfforts.get(uuid)
      if (se) data.effort = se.effort
      const sp = sessionPermissionModes.get(uuid)
      if (sp) data.permissionMode = sp.mode
      const visionModel = sm?.model ?? getGlobalActiveModel()
      data.vision = visionModel ? modelSupportsVision(visionModel) : false
      data.queued = sessionQueues.get(uuid)?.items ?? []
      data.tasks = sessionTasks.get(uuid)?.tasks ?? []
      data.deltaSeq = sessionDeltaSeq.get(uuid) ?? 0
      // 2026-11-28 用量/上下文：CLI usage-state 快照原样附带（无活动 CLI → null）。
      // 2026-12-13：老 CLI 不带 turns 时，用完整转录里的 DisplayMessage.turnUsage 重建每回合点并回写快照。
      const us = sessionUsageState.get(uuid)
      let usageOut = us?.usage ?? null
      if (usageOut && typeof usageOut === 'object' && !Array.isArray((usageOut as { turns?: unknown }).turns)) {
        const display = Array.isArray(data.display) ? data.display : data.messages
        const turns = rebuildTurnPoints(uuid, Array.isArray(display) ? display : [])
        if (turns.length) {
          usageOut = { ...(usageOut as Record<string, unknown>), turns }
          sessionUsageState.set(uuid, { usage: usageOut, context: us?.context ?? null, updatedAt: Date.now() })
        }
      }
      data.usage = usageOut
      data.context = us?.context ?? null
      // 2026-11-28 摘要浮层：CLI files-state 快照原样附带（无活动 CLI → 空）。
      const fs = sessionFilesState.get(uuid)
      data.filesState = fs
        ? {
            pasted: fs.pasted,
            newFiles: fs.newFiles,
            subagents: fs.subagents,
            teammates: fs.teammates,
            shells: fs.shells,
            plugins: fs.plugins,
          }
        : null
      sendJson(res, 200, data)
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/conversation') {
    try {
      const parsed = await readReportBody(req)
      const sid = typeof parsed.sessionId === 'string' ? parsed.sessionId : ''
      const msgs = Array.isArray(parsed.messages) ? parsed.messages : null
      if (!sid || !msgs) {
        sendJson(res, 400, { error: 'invalid body' })
        return true
      }
      const base =
        typeof parsed.base === 'number' && Number.isInteger(parsed.base) && parsed.base >= 0 ? parsed.base : -1
      let merged = msgs
      if (base >= 0) {
        const prev = conversationDisplays.get(sid)?.messages
        if (Array.isArray(prev) && base <= prev.length) {
          merged = prev.slice(0, base).concat(msgs)
        }
      }
      conversationDisplays.set(sid, { messages: merged, updatedAt: Date.now() })
      sweepStaleMaps()
      sendJson(res, 200, { ok: true, cached: merged.length })
    } catch (error) {
      sendReportBodyError(res, error)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/activity') {
    try {
      const parsed = await readReportBody(req)
      const sid = typeof parsed.sessionId === 'string' ? parsed.sessionId : ''
      const status =
        typeof parsed.status === 'string' && ['busy', 'idle', 'waiting'].includes(parsed.status)
          ? parsed.status
          : null
      if (!sid || !status) {
        sendJson(res, 400, { error: 'invalid body' })
        return true
      }
      sessionActivity.set(sid, {
        status,
        pid: Number(parsed.pid) || 0,
        cwd: typeof parsed.cwd === 'string' && parsed.cwd ? parsed.cwd : undefined,
        updatedAt: Date.now(),
      })
      sweepStaleMaps()
      const s = `data: ${JSON.stringify({ type: 'activity', session: sid, state: status })}\n\n`
      sendAll(sseClients, (c) => {
        c.res.write(s)
      })
      sendJson(res, 200, { ok: true })
    } catch (error) {
      sendReportBodyError(res, error)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/model-report') {
    try {
      const parsed = await readReportBody(req)
      const sid = typeof parsed.sessionId === 'string' ? parsed.sessionId : ''
      const model = typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : ''
      const hasEffort = Object.prototype.hasOwnProperty.call(parsed, 'effort')
      const rawEffort =
        typeof parsed.effort === 'string' ? parsed.effort.trim() : parsed.effort === null ? '' : undefined
      const reportedEffort =
        !rawEffort || rawEffort === 'off' || rawEffort === 'auto' || rawEffort === 'default' ? null : rawEffort
      const hasPermissionMode = Object.prototype.hasOwnProperty.call(parsed, 'permissionMode')
      const reportedPermissionMode = normalizePermissionMode(parsed.permissionMode) ?? ''
      if (!sid || (!model && !hasEffort && !hasPermissionMode)) {
        sendJson(res, 400, { error: 'invalid body' })
        return true
      }
      const modelTs = Date.now()
      const PENDING_SWITCH_SENT_WINDOW_MS = 15_000
      const intent = pendingModelSwitch.get(sid)
      const modelConfirmed =
        !intent ||
        intent.model === model ||
        !intent.sentAt ||
        modelTs - intent.sentAt > PENDING_SWITCH_SENT_WINDOW_MS
      if (modelConfirmed) pendingModelSwitch.delete(sid)
      if (model && modelConfirmed) {
        sessionModels.set(sid, { model, updatedAt: modelTs })
        recordSessionModelLaunch(sid, model)
      }
      if (hasEffort) sessionEfforts.set(sid, { effort: reportedEffort ?? null, updatedAt: modelTs })
      if (hasPermissionMode && reportedPermissionMode) {
        sessionPermissionModes.set(sid, { mode: reportedPermissionMode, updatedAt: modelTs })
      }
      sweepStaleMaps()
      if (model && modelConfirmed) {
        const s = `data: ${JSON.stringify({ type: 'model', session: sid, model, modelTs })}\n\n`
        sendAll(sseClients, (c) => {
          c.res.write(s)
        })
      }
      if (hasPermissionMode && reportedPermissionMode) {
        const s = `data: ${JSON.stringify({ type: 'permission-mode', session: sid, mode: reportedPermissionMode })}\n\n`
        sendAll(sseClients, (c) => {
          c.res.write(s)
        })
      }
      sendJson(res, 200, { ok: true })
    } catch (error) {
      sendReportBodyError(res, error)
    }
    return true
  }

  return false
}
