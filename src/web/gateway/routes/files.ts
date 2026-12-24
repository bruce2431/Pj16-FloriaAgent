import { closeSync, createReadStream, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { getProjectRoot } from '../../../bootstrap/state.js'
import { getFileCacheDir } from '../../../utils/fileCache.js'
import {
  MAX_FILE_WRITE_BYTES,
  MIME,
  readBodyWithLimit,
  readReportBody,
  ReportBodyTooLargeError,
  resolveWithinRoot,
  sendError,
  sendJson,
  sendReportBodyError,
  sniffBinary,
} from '../../core/utils.js'
import {
  archiveProjectEntry,
  createProjectEntry,
  moveProjectEntry,
  readFileHistory,
  readProjectComments,
  renameProjectEntry,
  revealInExplorer,
  trashProjectEntry,
  writeProjectComments,
  writeProjectFile,
} from '../../domain/files.js'
import { archiveProject, deleteTempProject, renameProjectDir } from '../../domain/projectOps.js'
import {
  deriveProjectDescription,
  findProjectReadme,
  findProjects,
  listOneLevel,
  TREE_BUDGET,
  walkProjectTree,
} from '../../domain/projects.js'
import { listSessions, resolveUploadSession } from '../../domain/sessions.js'
import { ensureSseWatches } from '../../domain/sse.js'
import { uploadProjectFile } from '../../domain/uploads.js'
import { webSessionProjectRoot } from '../../domain/webSessions.js'
import type { RouteContext } from './types.js'
import { handleUpload } from './uploads.js'

// 文件浏览卡用：工作区根内的路径解析，接受相对工作区根的路径或工作区内的绝对路径（含 Windows 盘符）。
function resolveWorkspacePath(root: string, raw: string): string | null {
  const base = resolve(root)
  const p = String(raw || '').trim()
  if (!p) return base
  if (/^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p)) {
    const abs = resolve(p)
    return abs === base || abs.startsWith(base + sep) ? abs : null
  }
  return resolveWithinRoot(base, p)
}

// realpath 校验：防止符号链接跳出工作区根。
function withinRealRoot(root: string, abs: string): boolean {
  try {
    const base = realpathSync(resolve(root))
    const target = realpathSync(abs)
    return target === base || target.startsWith(base + sep)
  } catch {
    return false
  }
}

// 文件操作基址：空 label = 全局（工作区根），与全局文件树/会话落点一致。
function entryBase(root: string, label: string): { base: string; name: string } | null {
  if (!label) {
    const g = findProjects(root).find((x) => x.scope === 'global')
    return g ? { base: resolve(g.dir, '..', '..'), name: g.label } : null
  }
  const p = findProjects(root).find((g) => g.label === label)
  return p ? { base: resolve(p.dir, '..', '..'), name: label } : null
}
// 全局（空 label）禁止操作点开头路径（.claude/.trash 等内部目录）；项目内行为不变。
function globalDotPath(label: string, p: string): boolean {
  return !label && (String(p || '').split(/[\\/]/)[0] || '').startsWith('.')
}

export async function handleFileRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, url, root } = ctx

  if (req.method === 'GET' && url.pathname === '/gateway/project') {
    const pLabel = url.searchParams.get('label') || ''
    // 空 label = 全局（工作区根）：列工作区根文件树，与全局会话的落点一致。
    const pProj = pLabel
      ? findProjects(root).find((g) => g.label === pLabel)
      : findProjects(root).find((g) => g.scope === 'global')
    if (!pProj) {
      sendJson(res, 404, { error: 'project not found' })
      return true
    }
    try {
      const pDir = resolve(pProj.dir, '..', '..')
      const budget = { n: TREE_BUDGET }
      const files = walkProjectTree(pDir, budget) ?? []
      const readme = findProjectReadme(pDir)
      const list = await listSessions(root)
      const pSessions = (list.sessions as Array<Record<string, unknown>>)
        .filter((s) => pLabel
          ? s.projectScope === pProj.scope && s.projectLabel === pLabel
          : s.projectScope === 'global')
        .map((s) => ({
          hash: String(s.file).replace(/\.jsonl$/, ''),
          id: s.id,
          title: s.title,
          messageCount: s.messageCount,
          updatedAt: s.updatedAt,
        }))
        .slice(0, 100)
      sendJson(res, 200, {
        label: pLabel,
        scope: pProj.scope,
        hasPreview: pProj.hasPreview,
        description: deriveProjectDescription(readme, pLabel),
        files,
        readme,
        sessionCount: pSessions.length,
        sessions: pSessions,
        lastActive: pSessions.length ? (pSessions[0].updatedAt as number) : 0,
      })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/gateway/file') {
    const fLabel = url.searchParams.get('label') || ''
    const fPath = url.searchParams.get('path') || ''
    const fDl = url.searchParams.get('dl') === '1'
    let fDir: string
    const fProj = findProjects(root).find((g) => g.label === fLabel)
    if (fProj) {
      fDir = resolve(fProj.dir, '..', '..')
    } else if (!fLabel) {
      // 无 label（工作区根会话）：默认拒绝点开头的内部路径；仅放行本会话任务输出
      // `.claude/tasks/<sessionId>/<taskId>.output`（摘要「后台任务」页只读查看用）。
      const globalTaskOutput = /^\.claude[\\/]tasks[\\/][A-Za-z0-9_-]{1,80}[\\/][A-Za-z0-9_-]{1,80}\.output$/.test(fPath)
      // 插件 / 技能条目自声明图标：只放行 `<条目目录>/**/图片`，供 <img src> 读取
      const globalPluginIcon =
        /^\.claude[\\/](?:plugins|skills)[\\/][^\\/]+[\\/](?:[^\\/]+[\\/])*[^\\/]+\.(?:svg|png|jpe?g|webp|gif|ico)$/i.test(fPath) &&
        !/[\\/]\.\.(?:[\\/]|$)/.test(fPath)
      if (!globalTaskOutput && !globalPluginIcon && (fPath.split(/[\\/]/)[0] || '').startsWith('.')) {
        sendJson(res, 403, { error: 'forbidden' })
        return true
      }
      fDir = root
    } else {
      sendJson(res, 404, { error: 'project not found' })
      return true
    }
    const fAbs = resolve(fDir, fPath)
    if (fAbs !== fDir && !fAbs.startsWith(fDir + sep)) {
      sendJson(res, 403, { error: 'forbidden' })
      return true
    }
    if (!existsSync(fAbs) || !statSync(fAbs).isFile()) {
      sendJson(res, 404, { error: 'not found' })
      return true
    }
    const fStat = statSync(fAbs)
    if (!fDl && fStat.size > 4 * 1024 * 1024) {
      sendJson(res, 413, { error: 'too large' })
      return true
    }
    const fMtime = fStat.mtimeMs
    const fHeaders: Record<string, string> = {
      'Cache-Control': 'no-cache',
      ETag: `"${fMtime}"`,
      'Last-Modified': new Date(fMtime).toUTCString(),
    }
    if (fDl) {
      const fName = basename(fAbs)
      const fAscii = fName.replace(/[^\x20-\x7e]|["\\]/g, '_')
      const fEnc = encodeURIComponent(fName).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
      fHeaders['Content-Length'] = String(fStat.size)
      fHeaders['Content-Disposition'] = `attachment; filename="${fAscii}"; filename*=UTF-8''${fEnc}`
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, fHeaders)
      res.end()
      return true
    }
    if (fDl) {
      res.writeHead(200, { ...fHeaders, 'Content-Type': 'application/octet-stream' })
      const fStream = createReadStream(fAbs)
      fStream.on('error', () => res.destroy())
      fStream.pipe(res)
      return true
    }
    const fBuf = readFileSync(fAbs)
    const fType = MIME[extname(fAbs)] ?? (sniffBinary(fBuf) ? 'application/octet-stream' : 'text/plain; charset=utf-8')
    res.writeHead(200, { ...fHeaders, 'Content-Type': fType })
    res.end(fBuf)
    return true
  }

  // 任务输出只读（2026-12-06，摘要「后台任务」→ shell标签页）：CLI files-state 的 shells[].outputFile
  // 直接给绝对路径，免去按 session 猜项目根。只放行 `.claude/tasks/<会话>/<taskId>.output` 形状；
  // 原样返回字节（子进程输出可能是 GBK，编码探测交给页面）。>4MB 返回尾部 512KB 并带 X-Truncated。
  if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/gateway/task-output') {
    const tPath = url.searchParams.get('path') || ''
    if (!/[\\/]\.claude[\\/]tasks[\\/][^\\/]+[\\/][A-Za-z0-9_-]+\.output$/.test(tPath)) {
      sendJson(res, 403, { error: 'forbidden' })
      return true
    }
    const tAbs = resolve(tPath)
    let tStat: ReturnType<typeof statSync>
    try {
      tStat = statSync(tAbs)
    } catch {
      sendJson(res, 404, { error: 'not found' })
      return true
    }
    if (!tStat.isFile()) {
      sendJson(res, 404, { error: 'not found' })
      return true
    }
    const TASK_OUT_MAX = 4 * 1024 * 1024
    const TASK_OUT_TAIL = 512 * 1024
    let buf: Buffer
    let truncated = false
    if (tStat.size > TASK_OUT_MAX) {
      const tailBytes = TASK_OUT_TAIL
      buf = Buffer.allocUnsafe(tailBytes)
      const fd = openSync(tAbs, 'r')
      try {
        readSync(fd, buf, 0, tailBytes, tStat.size - tailBytes)
      } finally {
        closeSync(fd)
      }
      truncated = true
    } else {
      buf = readFileSync(tAbs)
    }
    const tHeaders: Record<string, string> = {
      'Cache-Control': 'no-cache',
      'Content-Type': 'application/octet-stream',
      'X-Truncated': truncated ? '1' : '0',
      'Content-Length': String(buf.length),
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, tHeaders)
      res.end()
      return true
    }
    res.writeHead(200, tHeaders)
    res.end(buf)
    return true
  }

  if (req.method === 'GET' && url.pathname === '/gateway/file-history') {
    const hLabel = url.searchParams.get('label') || ''
    const hPath = url.searchParams.get('path') || ''
    const hSession = url.searchParams.get('session') || ''
    const data = readFileHistory(root, hLabel, hPath, hSession)
    sendJson(res, data.status, data.body)
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/file/rename') {
    try {
      const rp = await readReportBody(req)
      const rLabel = typeof rp.label === 'string' ? rp.label : ''
      const rBase = entryBase(root, rLabel)
      if (!rBase) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      if (globalDotPath(rLabel, typeof rp.path === 'string' ? rp.path : '')) {
        sendJson(res, 403, { error: 'forbidden' })
        return true
      }
      const rOut = renameProjectEntry(
        rBase.base,
        typeof rp.path === 'string' ? rp.path : '',
        typeof rp.name === 'string' ? rp.name : '',
      )
      if (!rOut.ok) sendJson(res, rOut.code, { error: rOut.error })
      else sendJson(res, 200, rOut)
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/file/move') {
    try {
      const mp = await readReportBody(req)
      const mLabel = typeof mp.label === 'string' ? mp.label : ''
      const mBase = entryBase(root, mLabel)
      if (!mBase) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      if (globalDotPath(mLabel, typeof mp.path === 'string' ? mp.path : '') || globalDotPath(mLabel, typeof mp.dir === 'string' ? mp.dir : '')) {
        sendJson(res, 403, { error: 'forbidden' })
        return true
      }
      const mOut = moveProjectEntry(
        mBase.base,
        typeof mp.path === 'string' ? mp.path : '',
        typeof mp.dir === 'string' ? mp.dir : '',
      )
      if (!mOut.ok) sendJson(res, mOut.code, { error: mOut.error })
      else sendJson(res, 200, mOut)
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/file/write') {
    try {
      let wBody: unknown
      try {
        wBody = JSON.parse((await readBodyWithLimit(req, MAX_FILE_WRITE_BYTES)).toString('utf8') || '{}')
      } catch (e) {
        if (e instanceof ReportBodyTooLargeError) {
          sendJson(res, 413, { error: 'too large' })
          return true
        }
        throw e
      }
      if (wBody === null || typeof wBody !== 'object' || Array.isArray(wBody)) {
        sendJson(res, 400, { error: 'invalid body' })
        return true
      }
      const wp = wBody as Record<string, unknown>
      let wsid: string | undefined
      if (wp.sid !== undefined && wp.sid !== null && wp.sid !== '') {
        if (typeof wp.sid !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(wp.sid)) {
          sendJson(res, 400, { error: 'invalid sid' })
          return true
        }
        wsid = wp.sid
      }
      const wLabel = typeof wp.label === 'string' ? wp.label : ''
      const wBase = entryBase(root, wLabel)
      if (!wBase) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      if (globalDotPath(wLabel, typeof wp.path === 'string' ? wp.path : '')) {
        sendJson(res, 403, { error: 'forbidden' })
        return true
      }
      const wOut = writeProjectFile(
        wBase.base,
        typeof wp.path === 'string' ? wp.path : '',
        typeof wp.content === 'string' ? wp.content : '',
        typeof wp.baseMtime === 'number' ? wp.baseMtime : undefined,
        { writer: 'web', sid: wsid },
      )
      if (!wOut.ok) sendJson(res, wOut.code, { error: wOut.error })
      else sendJson(res, 200, wOut)
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'GET' && url.pathname === '/gateway/comments') {
    const cLabel = url.searchParams.get('label') || ''
    const cProj = findProjects(root).find((g) => g.scope === 'project' && g.label === cLabel)
    if (!cProj) {
      sendJson(res, 404, { error: 'project not found' })
      return true
    }
    sendJson(res, 200, { comments: readProjectComments(resolve(cProj.dir, '..', '..')) })
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/comments') {
    try {
      const cb = await readReportBody(req)
      const cProj = findProjects(root).find(
        (g) => g.scope === 'project' && g.label === (typeof cb.label === 'string' ? cb.label : ''),
      )
      if (!cProj) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      const cOut = writeProjectComments(
        resolve(cProj.dir, '..', '..'),
        Array.isArray(cb.comments) ? cb.comments : [],
      )
      if (!cOut.ok) sendJson(res, cOut.code, { error: cOut.error })
      else sendJson(res, 200, cOut)
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/project/archive') {
    try {
      const ap = await readReportBody(req)
      const aLabel = typeof ap.label === 'string' ? ap.label : ''
      if (!findProjects(root).some((g) => g.scope === 'project' && g.label === aLabel)) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      const aOut = await archiveProject(root, aLabel)
      if (!aOut.ok) sendJson(res, aOut.code, { error: aOut.error })
      else sendJson(res, 200, aOut)
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/project/delete') {
    try {
      const dpj = await readReportBody(req)
      const dLabel = typeof dpj.label === 'string' ? dpj.label : ''
      if (!findProjects(root).some((g) => g.scope === 'project' && g.label === dLabel)) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      const dOut = deleteTempProject(root, dLabel)
      if (!dOut.ok) sendJson(res, dOut.code, { error: dOut.error })
      else sendJson(res, 200, dOut)
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/project/rename') {
    try {
      const rpj = await readReportBody(req)
      const rLabel = typeof rpj.label === 'string' ? rpj.label : ''
      const rName = typeof rpj.name === 'string' ? rpj.name : ''
      if (!findProjects(root).some((g) => g.scope === 'project' && g.label === rLabel)) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      const rOut = renameProjectDir(root, rLabel, rName)
      if (!rOut.ok) sendJson(res, rOut.code, { error: rOut.error })
      else {
        ensureSseWatches(root)
        sendJson(res, 200, rOut)
      }
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/file/archive') {
    try {
      const ap2 = await readReportBody(req)
      const aLabel = typeof ap2.label === 'string' ? ap2.label : ''
      const aBase = entryBase(root, aLabel)
      if (!aBase) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      if (globalDotPath(aLabel, typeof ap2.path === 'string' ? ap2.path : '')) {
        sendJson(res, 403, { error: 'forbidden' })
        return true
      }
      const aOut2 = await archiveProjectEntry(aBase.base, typeof ap2.path === 'string' ? ap2.path : '')
      if (!aOut2.ok) sendJson(res, aOut2.code, { error: aOut2.error })
      else sendJson(res, 200, aOut2)
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/file/delete') {
    try {
      const dp = await readReportBody(req)
      const dLabel = typeof dp.label === 'string' ? dp.label : ''
      const dBase = entryBase(root, dLabel)
      if (!dBase) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      if (globalDotPath(dLabel, typeof dp.path === 'string' ? dp.path : '')) {
        sendJson(res, 403, { error: 'forbidden' })
        return true
      }
      const dOut = trashProjectEntry(dBase.base, typeof dp.path === 'string' ? dp.path : '')
      if (!dOut.ok) sendJson(res, dOut.code, { error: dOut.error })
      else sendJson(res, 200, dOut)
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/file/reveal') {
    const tRevealIn = Date.now()
    try {
      const vp = await readReportBody(req)
      const vLabel = typeof vp.label === 'string' ? vp.label : ''
      const vBase = entryBase(root, vLabel)
      if (!vBase) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      if (globalDotPath(vLabel, typeof vp.path === 'string' ? vp.path : '')) {
        sendJson(res, 403, { error: 'forbidden' })
        return true
      }
      if (process.platform !== 'win32') {
        sendJson(res, 501, { error: 'unsupported platform' })
        return true
      }
      const vAbs = resolveWithinRoot(vBase.base, typeof vp.path === 'string' ? vp.path : '')
      if (!vAbs || !existsSync(vAbs)) {
        sendJson(res, vAbs ? 404 : 403, { error: vAbs ? 'not found' : 'forbidden' })
        return true
      }
      const isDirFlag = statSync(vAbs).isDirectory()
      const reveal = await revealInExplorer(vAbs, isDirFlag)
      if (reveal.ok) {
        console.log(
          `[gateway] ${reveal.via === 'arke' ? 'Arke' : '资源管理器'}定位 ${vBase.name} → ${vAbs}（${isDirFlag ? '目录' : '文件'} · 请求到响应 ${Date.now() - tRevealIn}ms）`,
        )
      }
      if (!reveal.ok) {
        // 不暴露完整路径，只回失败原因（不含路径的 hr 码）；前端 toast 直接呈现。
        sendJson(res, 500, { ok: false, error: reveal.error || '资源管理器打开失败' })
        return true
      }
      sendJson(res, 200, { ok: true })
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/file/create') {
    try {
      const cp = await readReportBody(req)
      const cLabel = typeof cp.label === 'string' ? cp.label : ''
      const cBase = entryBase(root, cLabel)
      if (!cBase) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      if (globalDotPath(cLabel, typeof cp.path === 'string' ? cp.path : '')) {
        sendJson(res, 403, { error: 'forbidden' })
        return true
      }
      const cOut = createProjectEntry(
        cBase.base,
        typeof cp.path === 'string' ? cp.path : '',
        typeof cp.name === 'string' ? cp.name : '',
        cp.dir === true,
      )
      if (!cOut.ok) sendJson(res, cOut.code, { error: cOut.error })
      else sendJson(res, 200, cOut)
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/file/upload') {
    try {
      const upLabel = url.searchParams.get('label') || ''
      const uBase = entryBase(root, upLabel)
      if (!uBase) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      if (globalDotPath(upLabel, url.searchParams.get('path') || '')) {
        sendJson(res, 403, { error: 'forbidden' })
        return true
      }
      let uBuf: Buffer
      try {
        uBuf = await readBodyWithLimit(req, 20 * 1024 * 1024)
      } catch (e) {
        if (e instanceof ReportBodyTooLargeError) {
          sendReportBodyError(res, e)
          return true
        }
        throw e
      }
      const uOut = uploadProjectFile(
        uBase.base,
        url.searchParams.get('path') || '',
        url.searchParams.get('name') || '',
        uBuf,
      )
      if (!uOut.ok) sendJson(res, uOut.code, { error: uOut.error })
      else sendJson(res, 200, uOut)
    } catch (e) {
      sendError(res, e)
    }
    return true
  }

  // 目录标签页（2026-12-06）：列工作区任意目录（含 .tools 等点开头目录），并回真实绝对路径。
  if (req.method === 'GET' && url.pathname === '/gateway/dir') {
    const dRaw = url.searchParams.get('path') || ''
    const dAbs = resolveWorkspacePath(root, dRaw)
    if (!dAbs) {
      sendJson(res, 403, { error: 'forbidden' })
      return true
    }
    let dStat: ReturnType<typeof statSync>
    try {
      dStat = statSync(dAbs)
    } catch {
      sendJson(res, 404, { error: 'not found' })
      return true
    }
    if (!withinRealRoot(root, dAbs)) {
      sendJson(res, 403, { error: 'forbidden' })
      return true
    }
    if (!dStat.isDirectory()) {
      sendJson(res, 400, { error: 'not a directory' })
      return true
    }
    let dEnts
    try {
      dEnts = readdirSync(dAbs, { withFileTypes: true })
    } catch {
      dEnts = []
    }
    const dRoot = resolve(root)
    const entries = dEnts.map((e) => {
      let isDir = e.isDirectory()
      let size = 0
      let mtime = 0
      try {
        const st = statSync(join(dAbs, e.name))
        isDir = st.isDirectory()
        size = isDir ? 0 : st.size
        mtime = st.mtimeMs
      } catch {
        /* 无权限的条目按名字展示 */
      }
      return { name: e.name, type: isDir ? 'dir' : 'file', size, mtime }
    })
    entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
    sendJson(res, 200, {
      root: dRoot,
      abs: dAbs,
      path: relative(dRoot, dAbs).replace(/\\/g, '/'),
      entries,
    })
    return true
  }

  // 目录标签页的文件字节：工作区内任意文件（文本/图片/PDF 预览与下载）。
  if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/gateway/raw') {
    const rRaw = url.searchParams.get('path') || ''
    const rAbs = resolveWorkspacePath(root, rRaw)
    if (!rAbs) {
      sendJson(res, 403, { error: 'forbidden' })
      return true
    }
    let rStat: ReturnType<typeof statSync>
    try {
      rStat = statSync(rAbs)
    } catch {
      sendJson(res, 404, { error: 'not found' })
      return true
    }
    if (!withinRealRoot(root, rAbs)) {
      sendJson(res, 403, { error: 'forbidden' })
      return true
    }
    if (!rStat.isFile()) {
      sendJson(res, 400, { error: 'not a file' })
      return true
    }
    const rType = MIME[extname(rAbs)] ?? 'application/octet-stream'
    const rHeaders: Record<string, string> = {
      'Content-Type': rType,
      'Content-Length': String(rStat.size),
      'Cache-Control': 'no-cache',
      'Last-Modified': new Date(rStat.mtimeMs).toUTCString(),
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, rHeaders)
      res.end()
      return true
    }
    res.writeHead(200, rHeaders)
    const rStream = createReadStream(rAbs)
    rStream.on('error', () => res.destroy())
    rStream.pipe(res)
    return true
  }

  if (req.method === 'GET' && url.pathname === '/gateway/fs') {
    const qPath = (url.searchParams.get('path') || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
    const qAbs = resolveWithinRoot(root, qPath)
    if (!qAbs) {
      sendJson(res, 403, { error: 'forbidden' })
      return true
    }
    let qIsDir = false
    try {
      qIsDir = statSync(qAbs).isDirectory()
    } catch {
      qIsDir = false
    }
    if (!qIsDir) {
      sendJson(res, 404, { error: 'not a directory' })
      return true
    }
    const entries = listOneLevel(qAbs).map((e) => {
      try {
        return { ...e, mtime: statSync(join(qAbs, e.name)).mtimeMs }
      } catch {
        return e
      }
    })
    sendJson(res, 200, { path: qPath, entries })
    return true
  }

  if (req.method === 'POST' && url.pathname === '/gateway/upload') {
    return handleUpload(ctx)
  }

  if (req.method === 'GET' && url.pathname.startsWith('/gateway/file-cache/')) {
    const m = /^\/gateway\/file-cache\/([0-9a-f-]{36}|_pending)\/([^/]+)$/.exec(url.pathname)
    if (!m) {
      sendJson(res, 400, { error: 'invalid path' })
      return true
    }
    let fcKey = m[2]
    try {
      fcKey = decodeURIComponent(m[2])
    } catch {
      /* 畸形编码用原文 */
    }
    if (!fcKey || fcKey === '.' || fcKey === '..' || /[\\/]/.test(fcKey)) {
      sendJson(res, 400, { error: 'invalid name' })
      return true
    }
    const fcSid = (url.searchParams.get('sid') || '').trim()
    const fcProj = (url.searchParams.get('project') || '').trim()
    const fcSess = fcSid ? resolveUploadSession(fcSid, root) : null
    const fcRoot = (fcSess && fcSess.root) || (fcProj ? webSessionProjectRoot(fcProj) : getProjectRoot())
    const fcDir = getFileCacheDir(fcRoot, m[1])
    let fcHit = fcKey
    if (/^\d+$/.test(fcKey)) {
      try {
        fcHit = readdirSync(fcDir).find((f) => /^\d+\./.test(f) && f.startsWith(`${fcKey}.`)) || ''
      } catch {
        fcHit = ''
      }
      if (!fcHit) {
        sendJson(res, 404, { error: 'not found' })
        return true
      }
    }
    const fcPath = join(fcDir, fcHit)
    try {
      const buf = readFileSync(fcPath)
      res.writeHead(200, {
        'Content-Type': MIME[extname(fcPath)] || 'application/octet-stream',
        'Content-Length': buf.length,
        'Cache-Control': 'private, no-cache',
      })
      res.end(buf)
    } catch {
      sendJson(res, 404, { error: 'not found' })
    }
    return true
  }

  return false
}
