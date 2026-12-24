import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { filterConversationForDisplay } from '../../utils/conversationDisplay.js'
import { TEAM_LEAD_NAME } from '../../utils/swarm/constants.js'
import { parseSessionInfoFromLite } from '../../utils/listSessionsImpl.js'
import {
  extractJsonStringField,
  findLastCustomTitleCached,
  readSessionLite,
} from '../../utils/sessionStoragePortable.js'
import { sessionActivity, sweepStaleMaps, turnEndAt } from '../core/state.js'
import { isDir, isPidAlive, SESSION_UUID_RE } from '../core/utils.js'
import { findProjects } from './projects.js'
import { ensureSseWatches } from './sse.js'

function countUserAssistant(text: string): number {
  let n = 0
  for (const line of text.split('\n')) {
    if (line.includes('"type":"user"') || line.includes('"type":"assistant"')) n++
  }
  return n
}

type SessionCore = { title: string; messageCount: number; updatedAt: number; startAt?: number }
type SessionMeta = { sidechain: true } | (SessionCore & { createdAt: number })

function extractStartAt(head: string): number | undefined {
  let pos = 0
  while (pos < head.length) {
    const nl = head.indexOf('\n', pos)
    if (nl < 0) break
    const line = head.slice(pos, nl)
    pos = nl + 1
    if (!line.trim()) continue
    try {
      const o = JSON.parse(line) as { timestamp?: unknown }
      if (typeof o.timestamp === 'string') {
        const t = Date.parse(o.timestamp)
        if (Number.isFinite(t)) return t
      }
    } catch {
      /* 跳过坏行 */
    }
  }
  return undefined
}

/** 组员转录判定：存在同时带 teamName 与非 leader agentName 的记录（KAIROS 助手主会话每条记录带 teamName + agentName=team-lead，不能算组员）。 */
function hasTeammateIdentity(head: string): boolean {
  for (const line of head.split('\n')) {
    if (!line.includes('"teamName"') || !line.includes('"agentName"')) continue
    try {
      const o = JSON.parse(line) as { agentName?: unknown }
      if (typeof o.agentName === 'string' && o.agentName && o.agentName !== TEAM_LEAD_NAME) return true
    } catch {
      // 64KB head 尾部截断的半行：无法判定，跳过（真组员的完整记录仍会命中）。
    }
  }
  return false
}

async function parseMeta(file: string): Promise<SessionCore | { sidechain: true } | null> {
  const lite = await readSessionLite(file)
  if (!lite) return null
  const { head, tail, mtime } = lite
  if (head.includes('"isSidechain":true') || head.includes('"isSidechain": true')) return { sidechain: true }
  // 组员会话过滤：主会话（leader）的消息同样带 teamName，不能仅凭 teamName 判为 sidechain。
  // 组员转录的同一记录同时带 teamName 与 agentName；主会话只有 teamName（agentName 仅出现在
  // 独立的 agent-name 记录里，不与 teamName 同行）。
  if (hasTeammateIdentity(head)) return { sidechain: true }
  const messageCount = countUserAssistant(head) + (tail === head ? 0 : countUserAssistant(tail))
  const uuid = basename(file).replace(/\.jsonl$/, '')
  const info = parseSessionInfoFromLite(uuid, lite)
  let title = info ? info.summary : '（空会话）'
  if (tail !== head && extractJsonStringField(tail, 'customTitle') === undefined) {
    const last = await findLastCustomTitleCached(file, { size: lite.size, mtime: lite.mtime })
    if (last) title = last
  }
  return { title, messageCount, updatedAt: mtime, startAt: extractStartAt(head) }
}

const sessionMetaCache = new Map<string, { size: number; mtimeMs: number; meta: SessionMeta }>()

async function parseMetaCached(file: string): Promise<SessionMeta | null> {
  let st: Awaited<ReturnType<typeof stat>>
  try {
    st = await stat(file)
  } catch {
    return null
  }
  const cached = sessionMetaCache.get(file)
  if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) return cached.meta
  const meta = await parseMeta(file)
  if (meta) {
    const full: SessionMeta =
      'sidechain' in meta
        ? meta
        : {
            title: meta.title,
            messageCount: meta.messageCount,
            updatedAt: meta.updatedAt,
            createdAt: meta.startAt ?? meta.updatedAt,
          }
    sessionMetaCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, meta: full })
    if (sessionMetaCache.size > 4096) sessionMetaCache.delete(sessionMetaCache.keys().next().value!)
    return full
  }
  return null
}

// 多个页面同时刷新只建立一个索引。限制并发读取，避免每个历史文件同时分配扫描缓冲区。
const scans = new Map<string, ReturnType<typeof scanSessions>>()
export function listSessions(root: string) {
  const current = scans.get(root)
  if (current) return current
  const scan = scanSessions(root).finally(() => scans.delete(root))
  scans.set(root, scan)
  return scan
}

async function scanSessions(root: string) {
  sweepStaleMaps()
  const groups = findProjects(root)
  ensureSseWatches(root, groups)
  const sessions: unknown[] = []
  for (const g of groups) {
    let files: string[] = []
    try {
      files = readdirSync(g.dir).filter((f) => f.endsWith('.jsonl') && SESSION_UUID_RE.test(f))
    } catch {
      continue
    }
    const metas = new Array<SessionMeta | null>(files.length)
    let next = 0
    await Promise.all(Array.from({ length: Math.min(files.length, 8) }, async () => {
      while (next < files.length) {
        const i = next++
        metas[i] = await parseMetaCached(join(g.dir, files[i]!))
      }
    }))
    for (let i = 0; i < files.length; i++) {
      const f = files[i]
      const meta = metas[i]
      if (!meta || 'sidechain' in meta) continue
      const p = join(g.dir, f)
      const uuid = f.replace(/\.jsonl$/, '')
      const act = sessionActivity.get(uuid)
      const state = act && isPidAlive(act.pid) ? act.status : null
      sessions.push({
        id: Buffer.from(p).toString('base64url'),
        projectLabel: g.label,
        projectScope: g.scope,
        preview: g.hasPreview,
        file: basename(p),
        title: meta.title,
        messageCount: meta.messageCount,
        updatedAt: meta.updatedAt,
        createdAt: meta.createdAt,
        state,
        turnEndAt: turnEndAt.get(uuid),
      })
    }
  }
  sessions.sort((a, b) => (b as { updatedAt: number }).updatedAt - (a as { updatedAt: number }).updatedAt)
  return { workspace: root, groups, sessions }
}

export function decodeSessionPath(id: string, root: string): { path: string; uuid: string } {
  const p = Buffer.from(id, 'base64url').toString('utf8')
  const rootWithSep = root.endsWith(sep) ? root : root + sep
  if (!p.startsWith(rootWithSep)) throw new Error('越界路径被拒绝: ' + p)
  return { path: p, uuid: basename(p).replace(/\.jsonl$/, '') }
}

export function sessionRootFromId(id: string, root: string): string | null {
  try {
    const { path: p } = decodeSessionPath(id, root)
    const marker = sep + '.claude' + sep + 'projects'
    const k = p.toLowerCase().lastIndexOf(marker.toLowerCase())
    return k > 0 ? p.slice(0, k) : null
  } catch {
    return null
  }
}

export function resolveUploadSession(id: string, root: string): { root: string; dirKey: string } | null {
  const fullRoot = sessionRootFromId(id, root)
  if (fullRoot) {
    try {
      const { uuid } = decodeSessionPath(id, root)
      if (/^[0-9a-f-]{36}$/i.test(uuid)) return { root: fullRoot, dirKey: uuid }
    } catch {
      /* 落到裸 uuid 分支 */
    }
  }
  const uuid = String(id || '').trim().replace(/\.jsonl$/i, '')
  if (!/^[0-9a-f-]{36}$/i.test(uuid)) return null
  for (const g of findProjects(root)) {
    if (!isDir(g.dir)) continue
    if (existsSync(join(g.dir, `${uuid}.jsonl`))) {
      return { root: resolve(g.dir, '..', '..'), dirKey: uuid }
    }
  }
  return null
}

export async function readSession(id: string, root: string) {
  const { path: p } = decodeSessionPath(id, root)
  if (!existsSync(p) || !statSync(p).isFile()) {
    const marker = sep + '.claude' + sep + 'projects'
    const k = p.toLowerCase().lastIndexOf(marker.toLowerCase())
    return { file: basename(p), path: p, messages: [], cwd: k > 0 ? p.slice(0, k) : undefined }
  }
  const records: Record<string, unknown>[] = []
  let cwd: string | undefined
  function consume(line: string): void {
    const s = line.trim()
    if (!s) return
    try {
      const r = JSON.parse(s)
      if (!cwd && typeof (r as { cwd?: unknown }).cwd === 'string' && (r as { cwd: string }).cwd) {
        cwd = (r as { cwd: string }).cwd
      }
      if (
        r &&
        typeof r === 'object' &&
        typeof (r as { type?: unknown }).type === 'string' &&
        ['user', 'assistant', 'system', 'attachment', 'progress'].includes((r as { type: string }).type)
      ) {
        records.push(r)
      }
    } catch {
      /* 跳过坏行 */
    }
  }
  // 分块让出事件循环。UTF-8 解码器处理跨块字符，超长记录仅在换行时合并一次。
  const fragments: string[] = []
  const input = createReadStream(p, { encoding: 'utf8', highWaterMark: 256 * 1024 })
  for await (const chunk of input) {
    const lines = String(chunk).split('\n')
    const end = lines.pop()!
    if (lines.length && fragments.length) {
      lines[0] = fragments.join('') + lines[0]
      fragments.length = 0
    }
    for (const line of lines) consume(line)
    if (end) fragments.push(end)
  }
  if (fragments.length) consume(fragments.join(''))
  const messages = filterConversationForDisplay(records as never, 'prompt-tail-think')
  // 上下文占用不在此计算（2026-11-28 下沉 CLI）：网关只做传输，context 由 CLI usage-state
  // 快照经 routes/sessions.ts 附带。
  return { file: basename(p), path: p, messages, cwd }
}

function tsMs(ts: unknown): number | undefined {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts
  if (typeof ts === 'string') {
    const n = Date.parse(ts)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

export type MergeMsg = { role: string; blocks: unknown[]; timestamp?: unknown; injected?: boolean }

export function mergeDisplayMessages(disk: MergeMsg[], live: MergeMsg[]): MergeMsg[] {
  if (!live.length) return disk
  if (!disk.length) return live
  const dLast = tsMs(disk[disk.length - 1].timestamp)
  const lLast = tsMs(live[live.length - 1].timestamp)
  if (dLast == null || lLast == null || lLast <= dLast) return disk
  const tail = live.filter((m) => (tsMs(m.timestamp) ?? 0) > dLast)
  return tail.length ? [...disk, ...tail] : disk
}
