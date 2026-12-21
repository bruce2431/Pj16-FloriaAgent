import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { CUSTOMIZATION_DISABLED_MARKER } from '../../../utils/customizationToggle.js'
import {
  backendProcesses,
  bpEpochOf,
  BP_COOKIE_KEY_RE,
  BP_COOKIE_TTL_MS,
  bpSessions,
  sockets,
  sweepBpSessions,
} from '../../core/state.js'
import type { BackendProc, BpSession } from '../../core/types.js'
import {
  isDir,
  MIME,
  readBodyWithLimit,
  readReportBody,
  ReportBodyTooLargeError,
  sendError,
  sendJson,
  sendReportBodyError,
} from '../../core/utils.js'
import { backendProcAlive, backendListening, ensureBackend, proxyBackendRequest, resolveFixedBackendPort, waitBackendReady } from '../../domain/backends.js'
import { callBrowserCard, cardHolders, listAllCaps, pickCardHolder, pickLatestHolder } from '../../domain/cards.js'
import {
  cardBackendKey,
  findEnabledCardBackend,
  findEnabledCardBackendBySeg,
  matchPortUrl,
  PREVIEW_INDEX_CARD_ID,
  previewDirOf,
  publicPreviewCard,
  readBackendCfg,
  readPortsTable,
  readPreviewCards,
  readPreviewPaneCards,
  readPreviewQuoteActions,
  resolvePortForUrl,
} from '../../domain/preview.js'
import { findProjects } from '../../domain/projects.js'
import { broadcastPreviewChanged } from '../../domain/sse.js'
import { bpCookiePath, BP_COOKIE_NAME, BP_LEGACY_COOKIE_NAME, parseCookieValues } from '../httpAuth.js'
import type { RouteContext } from './types.js'
import type { BackendCfg } from '../../core/types.js'

function bpCookieHeaders(label: string, key: string): string[] {
  return [
    `${BP_COOKIE_NAME}=${key}; Path=${bpCookiePath(label)}; HttpOnly; SameSite=Lax; Max-Age=86400`,
    `${BP_LEGACY_COOKIE_NAME}=; Path=/backend; HttpOnly; SameSite=Lax; Max-Age=0`,
    `${BP_LEGACY_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
  ]
}

// 签发/复用当前代次的代理票：已有有效票沿用，过期/代次不符/无票则发新票并写 Set-Cookie。
function issueBpTicket(
  req: RouteContext['req'],
  res: RouteContext['res'],
  label: string,
): BpSession {
  sweepBpSessions()
  const epoch = bpEpochOf(label)
  for (const v of parseCookieValues(req.headers.cookie, BP_COOKIE_NAME)) {
    if (!BP_COOKIE_KEY_RE.test(v)) continue
    const s = bpSessions.get(v)
    if (s && s.label === label && s.epoch === epoch) {
      s.expires = Date.now() + BP_COOKIE_TTL_MS
      return s
    }
  }
  const key = randomBytes(16).toString('hex')
  const sess: BpSession = { label, epoch, expires: Date.now() + BP_COOKIE_TTL_MS }
  bpSessions.set(key, sess)
  const prev = res.getHeader('Set-Cookie')
  const next = bpCookieHeaders(label, key)
  res.setHeader(
    'Set-Cookie',
    Array.isArray(prev) ? [...prev.map(String), ...next] : prev ? [String(prev), ...next] : next,
  )
  return sess
}

function resolveLaunchTarget(
  previewDir: string,
  label: string,
  cardHint: string,
  urlPath: string,
): { cardId: string; cfg: BackendCfg; baseUrl: string } | { error: string; cardId: string } {
  let cardId = cardHint
  if (!cardId && urlPath) {
    let seg = ''
    try {
      const p = decodeURIComponent(new URL(urlPath, 'http://localhost').pathname)
      const prefix = `/backend/${label}/`
      if (p.startsWith(prefix)) {
        const rest = p.slice(prefix.length).split('/').filter(Boolean)
        seg = rest[0] || ''
      }
    } catch {
      /* 非法 url 走项目级 */
    }
    if (seg) {
      const found = findEnabledCardBackendBySeg(previewDir, seg)
      if (found) cardId = found.id
    }
  }
  const card = cardId ? findEnabledCardBackend(previewDir, cardId) : undefined
  if (cardId && !card) return { error: 'no backend for card', cardId }
  const cfg = card ? card.cfg : readBackendCfg(previewDir)
  if (!cfg) return { error: cardId ? 'no backend for card' : 'no backend for project', cardId }
  return {
    cardId: card ? card.id : '',
    cfg,
    baseUrl: card ? `/backend/${label}/${card.id}/` : `/backend/${label}/`,
  }
}

type LaunchTarget = { cardId: string; cfg: BackendCfg; baseUrl: string }

async function startBackendForTarget(
  req: RouteContext['req'],
  res: RouteContext['res'],
  label: string,
  previewDir: string,
  target: LaunchTarget,
  waitMs: number,
): Promise<{ key: string; cfg: BackendCfg; proc: BackendProc; ready: boolean; alreadyRunning: boolean; ticket: BpSession }> {
  const key = target.cardId ? cardBackendKey(label, target.cardId) : label
  const fixedPort = await resolveFixedBackendPort(previewDir, target.baseUrl, target.cfg.port, key)
  const cfg: BackendCfg = { ...target.cfg, port: fixedPort }
  const pre = backendProcesses.get(key)
  const alreadyRunning = !!(pre && (pre.state === 'launching' || (pre.state === 'ready' && backendProcAlive(pre))))
  const proc = await ensureBackend(key, cfg)
  const ready = proc.state === 'ready' ? true : await waitBackendReady(proc, waitMs)
  const ticket = issueBpTicket(req, res, label)
  return { key, cfg, proc, ready, alreadyRunning, ticket }
}

export async function handlePreviewRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, url, root, auth } = ctx

  if (req.method === 'GET' && url.pathname === '/gateway/backend') {
    const bLabel = (url.searchParams.get('label') || '').trim()
    const bCardId = (url.searchParams.get('card') || '').trim()
    const bProj = findProjects(root).find((g) => g.label === bLabel && g.hasPreview)
    if (!bProj) {
      sendJson(res, 404, { error: 'no backend for project' })
      return true
    }
    const bPreviewDir = previewDirOf(bProj)
    const target = resolveLaunchTarget(bPreviewDir, bLabel, bCardId, '')
    if ('error' in target) {
      sendJson(res, 404, { error: target.error })
      return true
    }
    try {
      const { cfg: bCfg, proc, ready, alreadyRunning } = await startBackendForTarget(
        req,
        res,
        bLabel,
        bPreviewDir,
        target,
        12_000,
      )
      if (!ready && proc.state === 'failed') {
        sendJson(res, 500, {
          ok: false,
          state: 'failed',
          error: proc.lastError || '后端启动失败',
          port: proc.port,
        })
        return true
      }
      sendJson(res, 200, {
        ok: ready,
        state: ready ? 'ready' : proc.state || 'launching',
        url: `http://127.0.0.1:${proc.port}/`,
        port: proc.port,
        pid: proc.pid,
        name: proc.cfg.name || target.cardId || bLabel,
        alreadyRunning,
        ...(ready ? {} : { error: '应用仍在启动中，请稍后重试' }),
      })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  // 显式拉起：磁贴/摘要进入应用前先启动并等就绪；成功后签好代理票，随后同源 /backend 代理可直接进入。
  if (req.method === 'POST' && url.pathname === '/gateway/preview/launch') {
    try {
      let body: Record<string, unknown> = {}
      const rawBuf = await readBodyWithLimit(req, 64 * 1024)
      if (rawBuf.length > 0) {
        try {
          const parsed: unknown = JSON.parse(rawBuf.toString('utf8'))
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>
        } catch {
          sendJson(res, 400, { ok: false, error: 'invalid body' })
          return true
        }
      }
      const label = String(body.label || url.searchParams.get('label') || '').trim()
      const reqUrl = String(body.url || url.searchParams.get('url') || '').trim()
      const cardHint = String(body.card || url.searchParams.get('card') || '').trim()
      if (!label) {
        sendJson(res, 400, { ok: false, error: 'label 必填' })
        return true
      }
      const proj = findProjects(root).find((g) => g.label === label && g.hasPreview)
      if (!proj) {
        sendJson(res, 404, { ok: false, error: 'project not found' })
        return true
      }
      const pDir = previewDirOf(proj)
      const target = resolveLaunchTarget(pDir, label, cardHint, reqUrl)
      if ('error' in target) {
        sendJson(res, 404, { ok: false, error: target.error, label, card: target.cardId })
        return true
      }
      const { cfg, proc, ready, alreadyRunning } = await startBackendForTarget(req, res, label, pDir, target, 20_000)
      const name = proc.cfg.name || target.cardId || label
      if (!ready) {
        const state = proc.state || 'launching'
        sendJson(res, 200, {
          ok: false,
          state,
          label,
          card: target.cardId,
          port: proc.port,
          name,
          error: state === 'failed' ? proc.lastError || '后端启动失败' : '应用仍在启动中，请稍后重试',
        })
        return true
      }
      sendJson(res, 200, {
        ok: true,
        state: 'ready',
        label,
        card: target.cardId,
        port: proc.port,
        pid: proc.pid,
        name,
        alreadyRunning,
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (!res.headersSent) sendJson(res, 500, { ok: false, state: 'failed', error: msg })
    }
    return true
  }

  // 强制重建预览/扩展帧：广播 meta=true 的 preview-changed，客户端重拉卡表并给在场帧换 src（带 _r 绕缓存）。
  if (req.method === 'POST' && url.pathname === '/gateway/preview/rebuild') {
    try {
      const rbBuf = await readBodyWithLimit(req, 16 * 1024)
      let rbBody: unknown
      try {
        rbBody = JSON.parse(rbBuf.toString('utf8') || '{}')
      } catch {
        sendJson(res, 400, { error: 'invalid body' })
        return true
      }
      // body 可能按 GBK 发送（Windows curl 常见）：同一段字节再用 GBK 解一次，作为候选 label。
      let rbBodyGbk: unknown = null
      if (rbBuf.length > 0) {
        try {
          rbBodyGbk = JSON.parse(new TextDecoder('gbk').decode(rbBuf) || '{}')
        } catch {
          /* 非 GBK JSON，忽略 */
        }
      }
      const pickLabel = (o: unknown): string =>
        o && typeof o === 'object' && !Array.isArray(o) && typeof (o as Record<string, unknown>).label === 'string'
          ? ((o as Record<string, unknown>).label as string).trim()
          : ''
      const rbCandidates: string[] = []
      const rbQuery = (url.searchParams.get('label') || '').trim()
      if (rbQuery) rbCandidates.push(rbQuery)
      for (const l of [pickLabel(rbBody), pickLabel(rbBodyGbk)]) if (l && !rbCandidates.includes(l)) rbCandidates.push(l)
      const rbScope = (url.searchParams.get('scope') || '').trim()
      const rbProjects = findProjects(root)
      const rbGlobal = rbProjects.find((g) => g.scope === 'global')
      const rbNorm = (s: string): string => s.replace(/\s+/g, '').replace(/[·•・]/g, '·').toLowerCase()
      const rbIsGlobalWord = (s: string): boolean => {
        const n = rbNorm(s)
        return n === 'global' || n === '全局根' || n.startsWith('全局根')
      }
      let rbProj = rbScope === 'global' || rbCandidates.some(rbIsGlobalWord) ? rbGlobal : undefined
      if (!rbProj) {
        for (const raw of rbCandidates) {
          let decoded = raw
          try {
            decoded = decodeURIComponent(raw)
          } catch {
            /* 沿用原文 */
          }
          const hit = rbProjects.find((g) => g.label === raw || g.label === decoded)
          if (hit) {
            rbProj = hit
            break
          }
        }
      }
      if (!rbProj) {
        for (const raw of rbCandidates) {
          let decoded = raw
          try {
            decoded = decodeURIComponent(raw)
          } catch {
            /* 沿用原文 */
          }
          const n = rbNorm(decoded)
          const hit = rbProjects.find((g) => rbNorm(g.label) === n)
          if (hit) {
            rbProj = hit
            break
          }
        }
      }
      if (!rbProj && rbGlobal && rbCandidates.some((c) => c.includes('全局'))) rbProj = rbGlobal
      if (!rbProj) {
        console.log(`[gateway] preview/rebuild 未找到 label: ${JSON.stringify(rbCandidates)} scope=${rbScope}`)
        sendJson(res, 404, { error: 'project not found', received: rbCandidates, scope: rbScope })
        return true
      }
      const delivered = broadcastPreviewChanged(rbProj.label, '', true)
      sendJson(res, 200, { ok: true, label: rbProj.label, delivered })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'GET' && url.pathname === '/gateway/preview-cards') {
    const cLabel = url.searchParams.get('label') || ''
    const cProj = findProjects(root).find((g) => g.label === cLabel)
    if (!cProj || !cProj.hasPreview) {
      sendJson(res, 404, { error: 'project not found' })
      return true
    }
    try {
      const cDir = previewDirOf(cProj)
      // 网关单点归一：项目级 backend 存在时，该项目全部卡都视为 backend 卡（卡内 api/* 只有
      // /backend 代理链可达），前端不再各自推断。
      const projBackendName = cProj.backendCfg ? String(cProj.backendCfg.name || '') : ''
      const withBackend = <T extends { backend?: boolean; backendName?: string }>(c: T): T =>
        cProj.hasBackend ? { ...c, backend: true, backendName: c.backendName || projBackendName } : c
      const portTable = readPortsTable(cDir)
      const withPort = <T extends { id: string }>(c: T, cfgPort?: number): T & { port: number } => ({
        ...c,
        port: matchPortUrl(portTable, `/backend/${cLabel}/${c.id}/`) || cfgPort || 0,
      })
      // 每份卡表只扫描一次：视图卡与目录卡都带入各自 backendCfg.port 作为未入表时的回落。
      const viewCards = readPreviewCards(cDir).map((c) => ({
        card: publicPreviewCard(withBackend(c)) as { id: string } & Record<string, unknown>,
        cfgPort: c.backendCfg?.port || 0,
      }))
      const paneCards = readPreviewPaneCards(cDir).map((c) => ({
        card: publicPreviewCard(withBackend(c)) as { id: string } & Record<string, unknown>,
        cfgPort: c.backendCfg?.port || 0,
      }))
      sendJson(res, 200, {
        label: cLabel,
        cards: viewCards.map((x) => withPort(x.card, x.cfgPort)),
        quoteActions: readPreviewQuoteActions(cDir),
        previewCards: paneCards.map((x) => withPort(x.card, x.cfgPort)),
        hasBackend: !!cProj.hasBackend,
        backendName: projBackendName,
        backendPort: resolvePortForUrl(cDir, `/backend/${cLabel}/`) || cProj.backendCfg?.port || 0,
        hasIndex: existsSync(join(cDir, 'index.html')),
        indexEnabled: !existsSync(join(cDir, CUSTOMIZATION_DISABLED_MARKER)),
      })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/preview-cards/enable') {
    try {
      let evBody: unknown
      try {
        evBody = JSON.parse((await readBodyWithLimit(req, 64 * 1024)).toString('utf8') || '{}')
      } catch (e) {
        if (e instanceof ReportBodyTooLargeError) {
          sendJson(res, 413, { error: 'too large' })
          return true
        }
        throw e
      }
      if (evBody === null || typeof evBody !== 'object' || Array.isArray(evBody)) {
        sendJson(res, 400, { error: 'invalid body' })
        return true
      }
      const ev = evBody as Record<string, unknown>
      const evLabel = typeof ev.label === 'string' ? ev.label.trim() : ''
      const evCard = typeof ev.card === 'string' ? ev.card.trim() : ''
      const evEnabled = ev.enabled !== false
      if (!evLabel || !evCard) {
        sendJson(res, 400, { error: 'label/card 必填' })
        return true
      }
      if (!/^[a-zA-Z0-9_-]{1,32}$/.test(evCard)) {
        sendJson(res, 400, { error: 'card 非法' })
        return true
      }
      const evProj = findProjects(root).find((g) => g.label === evLabel && g.hasPreview)
      if (!evProj) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      const evPreview = previewDirOf(evProj)
      let evDir = ''
      if (evCard === PREVIEW_INDEX_CARD_ID) {
        if (!existsSync(join(evPreview, 'index.html'))) {
          sendJson(res, 404, { error: 'card not found' })
          return true
        }
        evDir = evPreview
      } else if (readPreviewPaneCards(evPreview).some((c) => c.id === evCard)) {
        evDir = join(evPreview, evCard)
      } else {
        const app = readPreviewCards(evPreview).find((c) => c.id === evCard)
        const first = app ? (app.path.split('#')[0] || '').split('/')[0] : ''
        if (first) evDir = join(evPreview, first)
      }
      const evTarget = evDir ? resolve(evDir) : ''
      if (!evTarget || !isDir(evTarget) || (evTarget !== evPreview && !evTarget.startsWith(evPreview + sep))) {
        sendJson(res, 404, { error: 'card not found' })
        return true
      }
      const evMarker = join(evTarget, CUSTOMIZATION_DISABLED_MARKER)
      if (evEnabled) {
        if (existsSync(evMarker)) unlinkSync(evMarker)
      } else if (!existsSync(evMarker)) {
        writeFileSync(evMarker, '')
      }
      sendJson(res, 200, { ok: true, label: evLabel, card: evCard, enabled: evEnabled })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'GET' && url.pathname === '/gateway/cards') {
    sendJson(res, 200, { devices: cardHolders.size, cards: listAllCaps() })
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/card-call') {
    let cc: Record<string, unknown>
    try {
      cc = await readReportBody(req)
    } catch (e) {
      sendReportBodyError(res, e)
      return true
    }
    const ccCmd = typeof cc.cmd === 'string' ? cc.cmd.trim() : ''
    if (!ccCmd) {
      sendJson(res, 400, { error: 'missing cmd' })
      return true
    }
    if (ccCmd === 'card:open') {
      const coArgs = cc.args && typeof cc.args === 'object' ? (cc.args as Record<string, unknown>) : {}
      const coLabel = typeof coArgs.label === 'string' ? coArgs.label.trim() : ''
      if (!coLabel) {
        sendJson(res, 400, { error: 'card:open 需要 args.label（项目 label）' })
        return true
      }
      if (!sockets.size) {
        sendJson(res, 503, { error: '当前无浏览器在线，卡片命令无处可达' })
        return true
      }
      const coHit = pickLatestHolder()
      if (!coHit) {
        sendJson(res, 503, { error: '在线浏览器均未上报卡片能力表，无法执行整卡显隐' })
        return true
      }
      const coTimeout = Math.max(500, Math.min(Number.isFinite(cc.timeoutMs) ? Number(cc.timeoutMs) : 8000, 60000))
      const coOut = await callBrowserCard(coHit.ws, { label: coLabel }, ccCmd, { label: coLabel }, coTimeout)
      const coWhere = { instanceId: coHit.cap.instanceId, label: coHit.cap.label, ns: coHit.cap.ns }
      if (coOut.kind === 'ok') sendJson(res, 200, { ok: true, result: coOut.result, card: coWhere })
      else if (coOut.kind === 'err') sendJson(res, 200, { ok: false, error: coOut.error, card: coWhere })
      else if (coOut.kind === 'timeout') {
        sendJson(res, 504, { error: `卡片命令超时（${coTimeout}ms）：${ccCmd}`, card: coWhere })
      } else sendJson(res, 504, { error: '持卡设备已断开', card: coWhere })
      return true
    }
    const ccTarget = {
      label: typeof cc.label === 'string' ? cc.label : '',
      ns: typeof cc.ns === 'string' ? cc.ns : '',
      instanceId: typeof cc.instanceId === 'string' ? cc.instanceId : '',
    }
    if (!ccTarget.label && !ccTarget.ns && !ccTarget.instanceId) {
      sendJson(res, 400, { error: 'missing target (label / ns / instanceId 至少其一)' })
      return true
    }
    if (!sockets.size) {
      sendJson(res, 503, { error: '当前无浏览器在线，卡片命令无处可达' })
      return true
    }
    const ccHit = pickCardHolder(ccTarget)
    if (!ccHit) {
      sendJson(res, 409, { error: '目标卡不在场', target: ccTarget, cards: listAllCaps() })
      return true
    }
    const ccTimeout = Math.max(500, Math.min(Number.isFinite(cc.timeoutMs) ? Number(cc.timeoutMs) : 8000, 60000))
    const ccOut = await callBrowserCard(ccHit.ws, ccTarget, ccCmd, cc.args ?? {}, ccTimeout)
    const ccWhere = { instanceId: ccHit.cap.instanceId, label: ccHit.cap.label, ns: ccHit.cap.ns }
    if (ccOut.kind === 'ok') sendJson(res, 200, { ok: true, result: ccOut.result, card: ccWhere })
    else if (ccOut.kind === 'err') sendJson(res, 200, { ok: false, error: ccOut.error, card: ccWhere })
    else if (ccOut.kind === 'timeout') {
      sendJson(res, 504, { error: `卡片命令超时（${ccTimeout}ms）：${ccCmd}`, card: ccWhere })
    } else sendJson(res, 504, { error: '持卡设备已断开', card: ccWhere })
    return true
  }

  const bpMatch = /^\/(?:backend|bp)\/([^/?]+)(\/[^?]*)?(\?.*)?$/.exec(req.url ?? '')
  if (bpMatch) {
    let bpLabel = ''
    try {
      bpLabel = decodeURIComponent(bpMatch[1])
    } catch {
      bpLabel = bpMatch[1]
    }
    sweepBpSessions()
    // 票与路径 label/代次不符时：有 floria_auth 等有效网关授权 → 自动重签；无授权才 401。
    const bpCurEpoch = bpEpochOf(bpLabel)
    let bpTicket: BpSession | undefined
    let bpStale = false
    for (const v of parseCookieValues(req.headers.cookie, BP_COOKIE_NAME)) {
      if (!BP_COOKIE_KEY_RE.test(v)) continue
      const s = bpSessions.get(v)
      if (!s) {
        bpStale = true
        continue
      }
      if (s.label === bpLabel && s.epoch === bpCurEpoch) {
        bpTicket = s
        break
      }
      bpStale = true
    }
    if (!bpTicket && !auth) {
      if (bpStale) sendJson(res, 401, { error: 'backend ticket label/epoch mismatch' })
      else sendJson(res, 401, { error: 'unauthorized' })
      return true
    }
    const bpProj = findProjects(root).find((g) => g.label === bpLabel && g.hasPreview)
    if (!bpProj) {
      sendJson(res, 404, { error: 'no backend for project' })
      return true
    }
    const bpPreviewDir = previewDirOf(bpProj)
    let bpSeg = ''
    try {
      bpSeg = decodeURIComponent((bpMatch[2] || '/').split('/').filter(Boolean)[0] || '')
    } catch {
      bpSeg = ''
    }
    const bpCard = findEnabledCardBackendBySeg(bpPreviewDir, bpSeg)
    const bpKey = bpCard ? cardBackendKey(bpLabel, bpCard.id) : bpLabel
    const bpCfgBase = bpCard ? bpCard.cfg : readBackendCfg(bpPreviewDir)
    if (!bpCfgBase) {
      sendJson(res, 404, { error: 'no backend for project' })
      return true
    }
    let bpProc: BackendProc
    try {
      const bpFixedPort = await resolveFixedBackendPort(
        bpPreviewDir,
        bpCard ? `/backend/${bpLabel}/${bpCard.id}/` : `/backend/${bpLabel}/`,
        bpCfgBase.port,
        bpKey,
      )
      const bpCfg: BackendCfg = { ...bpCfgBase, port: bpFixedPort }
      bpProc = await ensureBackend(bpKey, bpCfg)
      if (!(await backendListening(bpProc.port, 800))) {
        const ok = await waitBackendReady(bpProc, 10_000)
        if (!ok && !(await backendListening(bpProc.port, 600))) {
          sendJson(res, 502, { error: 'backend not ready', state: bpProc.state || 'launching' })
          return true
        }
      }
      // ensureBackend 可能刚重启后端（代次递增）：就绪后一次签票，避免同响应重复 Set-Cookie。
      bpTicket = issueBpTicket(req, res, bpLabel)
    } catch (e) {
      // 反代入口启动失败快速回 502，由启动页重试，避免浏览器等到上游超时。
      console.log(`[gateway] /backend ${bpLabel} 后端不可用: ${e instanceof Error ? e.message : String(e)}`)
      sendJson(res, 502, { error: 'backend unavailable', detail: e instanceof Error ? e.message : String(e) })
      return true
    }
    bpTicket.expires = Date.now() + BP_COOKIE_TTL_MS
    proxyBackendRequest(req, res, bpProc, `/backend/${bpMatch[1]}`, bpMatch[2] || '/', bpMatch[3] || '')
    return true
  }

  const pvMatch = /^\/preview\/([^/]+)((?:\/.*)?)$/.exec(url.pathname)
  if (req.method === 'GET' && pvMatch) {
    let pvLabel = pvMatch[1]
    try {
      pvLabel = decodeURIComponent(pvMatch[1])
    } catch {
      /* 保留原文 */
    }
    let pvRel = (pvMatch[2] || '').replace(/^\//, '') || 'index.html'
    try {
      pvRel = decodeURIComponent(pvRel)
    } catch {
      /* 保留原文 */
    }
    const pvProj = findProjects(root).find((g) => g.label === pvLabel && g.hasPreview)
    if (!pvProj) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not Found')
      return true
    }
    const pvDir = join(pvProj.dir, '..', 'preview')
    const pvFile = resolve(pvDir, pvRel)
    if (pvFile !== pvDir && !pvFile.startsWith(pvDir + sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Forbidden')
      return true
    }
    if (!existsSync(pvFile) || !statSync(pvFile).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not Found')
      return true
    }
    res.writeHead(200, {
      'Content-Type': MIME[extname(pvFile)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
    })
    res.end(readFileSync(pvFile))
    return true
  }

  return false
}
