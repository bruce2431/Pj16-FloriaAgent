import { statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { getProjectRoot } from '../../../bootstrap/state.js'
import { FILE_CACHE_DIR, PENDING_FILE_DIR } from '../../../utils/fileCache.js'
import type { UploadKind } from '../../core/types.js'
import {
  readBodyWithLimit,
  ReportBodyTooLargeError,
  resolveWithinRoot,
  sanitizeEntryName,
  sendError,
  sendJson,
  sendReportBodyError,
} from '../../core/utils.js'
import { findProjects } from '../../domain/projects.js'
import { resolveUploadSession } from '../../domain/sessions.js'
import { buildUploadReference, resolveUploadSlot, stampUploadName, storeUploadFile } from '../../domain/uploads.js'
import type { RouteContext } from './types.js'

export async function handleUpload(ctx: RouteContext): Promise<boolean> {
  const { req, res, url, root } = ctx
  try {
    const uSid = (url.searchParams.get('sid') || '').trim()
    const uProject = (url.searchParams.get('project') || '').trim()
    const uWorkFile = (url.searchParams.get('workFile') || '').trim()
    const uKindRaw = (url.searchParams.get('kind') || '').trim()
    if (uKindRaw && uKindRaw !== 'image' && uKindRaw !== 'file') {
      sendJson(res, 400, { error: 'invalid kind' })
      return true
    }
    const uKind: UploadKind = uKindRaw === 'image' ? 'image' : 'file'
    const uOriginalName = sanitizeEntryName(url.searchParams.get('name') || '') || 'file'
    const uStoredName = stampUploadName(uOriginalName)
    let uProjRoot = root
    if (uProject) {
      const g = findProjects(root).find((x) => x.label === uProject)
      if (!g) {
        sendJson(res, 404, { error: 'project not found' })
        return true
      }
      uProjRoot = resolve(g.dir, '..', '..')
    }
    let uSess: { root: string; dirKey: string } | null = null
    if (uSid) {
      uSess = resolveUploadSession(uSid, root)
      if (!uSess) {
        sendJson(res, 400, { error: 'invalid sid' })
        return true
      }
    }
    if (uWorkFile) {
      const wfAbs = resolveWithinRoot(uProjRoot, uWorkFile)
      if (!wfAbs) {
        sendJson(res, 403, { error: 'forbidden' })
        return true
      }
      try {
        if (!statSync(wfAbs).isFile()) {
          sendJson(res, 400, { error: 'workFile not found' })
          return true
        }
      } catch {
        sendJson(res, 400, { error: 'workFile not found' })
        return true
      }
    }
    const uResolved = resolveUploadSlot({
      projectRoot: uProjRoot,
      workFile: uWorkFile,
      kind: uKind,
      slotId: url.searchParams.get('slot') || '',
    })
    if (!uResolved.ok) {
      sendJson(res, uResolved.code, { error: uResolved.error })
      return true
    }
    const uSlot = uResolved.slot
    const uBuf = await readBodyWithLimit(req, 20 * 1024 * 1024)
    if (uSlot.storage.scope === 'session') {
      const uRoot = uSess ? uSess.root : uProject ? uProjRoot : getProjectRoot()
      const uDirKey = uSess ? uSess.dirKey : PENDING_FILE_DIR
      if (uSess && uProject && resolve(uSess.root).toLowerCase() !== resolve(uProjRoot).toLowerCase()) {
        console.log(`[gateway] upload: sid 与 project 归属不一致，以 sid 为准（${uSess.root}）`)
      }
      const stored = storeUploadFile(uRoot, `.claude/${FILE_CACHE_DIR}/${uDirKey}`, uStoredName, uBuf)
      if (!stored.ok) {
        sendJson(res, stored.code, { error: stored.error })
        return true
      }
      const uQuery = uSid
        ? '?sid=' + encodeURIComponent(uSid)
        : uProject
          ? '?project=' + encodeURIComponent(uProject)
          : ''
      sendJson(res, 200, {
        ok: true,
        slot: uSlot.id,
        scope: 'session',
        originalName: uOriginalName,
        name: stored.name,
        storedPath: `.claude/${FILE_CACHE_DIR}/${uDirKey}/${stored.name}`,
        relativePath: `${FILE_CACHE_DIR}/${uDirKey}/${stored.name}`,
        reference: '',
        url: `/gateway/file-cache/${uDirKey}/${encodeURIComponent(stored.name)}${uQuery}`,
        size: stored.size,
        fallback: uResolved.fallback,
        ...(uResolved.fallback ? { fallbackReason: uResolved.fallbackReason || '' } : {}),
      })
      return true
    }
    if (!uWorkFile) {
      sendJson(res, 400, { error: `${uSlot.id} 需要 workFile` })
      return true
    }
    if (!uProject) {
      sendJson(res, 400, { error: `${uSlot.id} 需要 project` })
      return true
    }
    const uWf = uWorkFile.replace(/\\/g, '/').replace(/^\/+/, '')
    const uDocDir = dirname(uWf) === '.' ? '' : dirname(uWf).replace(/\\/g, '/')
    const uRelDir = uDocDir ? `${uDocDir}/${uSlot.storage.directory}` : uSlot.storage.directory
    const stored = storeUploadFile(uProjRoot, uRelDir, uStoredName, uBuf)
    if (!stored.ok) {
      sendJson(res, stored.code, { error: stored.error })
      return true
    }
    const uRefPath =
      (uSlot.reference.pathPrefix ? uSlot.reference.pathPrefix + '/' : '') +
      `${uSlot.storage.directory}/${stored.name}`
    sendJson(res, 200, {
      ok: true,
      slot: uSlot.id,
      scope: 'document',
      originalName: uOriginalName,
      name: stored.name,
      storedPath: stored.relPath,
      relativePath: uRefPath,
      reference: buildUploadReference(uSlot, uKind, uRefPath, stored.name),
      url: `/gateway/file?label=${encodeURIComponent(uProject)}&path=${encodeURIComponent(stored.relPath)}`,
      size: stored.size,
      fallback: false,
    })
    return true
  } catch (e) {
    if (e instanceof ReportBodyTooLargeError) sendReportBodyError(res, e)
    else sendError(res, e)
  }
  return true
}
