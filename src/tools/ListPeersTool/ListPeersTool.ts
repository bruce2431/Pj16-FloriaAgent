/**
 * ListPeers —— 会话发现口（取代 SessionSearch；发送归 SendMessage 的 peer 分叉）。
 *
 * 发现按平台择传输：
 *   - 网关在线：GET /gateway/sessions（fetchDirectorySnapshot）→ 本项目最近 10 个会话；
 *   - 网关不在：扫本根转录（listSessionsImpl）+ `.claude/runtime/sessions` 注册表，
 *     Linux/mac 的注册表 `messagingSocketPath` 即 UDS 地址。
 * 只读；标题子串过滤；不扫跨项目（跨项目目标由用户 `[@会话:标题|sid]` 令牌给 sid）。
 */

import { feature } from 'bun:bundle'
import { readFile, readdir } from 'fs/promises'
import { join } from 'path'
import { z } from 'zod/v4'
import { getProjectRoot, getSessionId } from '../../bootstrap/state.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { errorMessage } from '../../utils/errors.js'
import { fetchDirectorySnapshot } from '../../utils/gatewayClient.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { listSessionsImpl } from '../../utils/listSessionsImpl.js'
import { getProjectRuntimeDir } from '../../utils/projectConfig.js'
import { jsonParse } from '../../utils/slowOperations.js'
import { LIST_PEERS_TOOL_NAME } from './constants.js'
import { getListPeersPrompt, LIST_PEERS_DESCRIPTION } from './prompt.js'
import { renderToolResultMessage, renderToolUseMessage } from './UI.js'

/** 候选集上限（与原 SessionSearch 一致：最近更新 10 个） */
const CANDIDATE_LIMIT = 10

const peerRowSchema = z.object({
  sid: z.string(),
  title: z.string(),
  updatedAt: z.number().nullable(),
  state: z.string().nullable(),
  /** Linux/mac 在线直投地址；Windows 走 sid（网关或文件箱） */
  address: z.string().nullable(),
})
type PeerRow = z.infer<typeof peerRowSchema>

const inputSchema = lazySchema(() =>
  z.strictObject({
    query: z
      .string()
      .optional()
      .describe('Optional title keyword (case-insensitive substring). Omit to list recent peers.'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    query: z.string().nullable(),
    source: z.enum(['gateway', 'local']),
    project: z.string(),
    searched: z.number(),
    matches: z.array(peerRowSchema),
    candidates: z.array(peerRowSchema),
    message: z.string(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type ListPeersOutput = z.infer<OutputSchema>

export type Input = z.infer<InputSchema>

const STATE_LABEL: Record<string, string> = {
  busy: '运行中',
  idle: '空闲',
  waiting: '等待输入',
}

const stateLabel = (state: string | null | undefined): string =>
  state ? (STATE_LABEL[state] ?? state) : '离线'

const formatTime = (ts: number | null | undefined): string =>
  typeof ts === 'number' ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '未知时间'

/** 会话注册（`.claude/runtime/sessions/<pid>.json`）→ sessionId 索引；失败返回空表（纯发现增强，不阻断） */
async function readRegistry(): Promise<
  Map<string, { name?: string; status?: string; socketPath?: string }>
> {
  const map = new Map<string, { name?: string; status?: string; socketPath?: string }>()
  try {
    const dir = getProjectRuntimeDir('runtime/sessions')
    const files = await readdir(dir)
    for (const file of files) {
      if (!/^\d+\.json$/.test(file)) continue
      try {
        const data = jsonParse(await readFile(join(dir, file), 'utf8')) as Record<string, unknown>
        const sid = data.sessionId
        if (typeof sid !== 'string') continue
        const name = typeof data.name === 'string' && data.name ? data.name : undefined
        const status = typeof data.status === 'string' ? data.status : undefined
        const socketPath =
          typeof data.messagingSocketPath === 'string' && data.messagingSocketPath
            ? data.messagingSocketPath
            : undefined
        map.set(sid, { name, status, socketPath })
      } catch {
        /* 单个注册文件损坏忽略 */
      }
    }
  } catch {
    /* 无注册表目录 */
  }
  return map
}

/** 网关链路：一次目录快照 → 本项目最近 10 个（自会话归属缺失时退化为全目录） */
async function discoverViaGateway(
  selfSid: string,
): Promise<{ project: string; rows: PeerRow[] }> {
  const snap = await fetchDirectorySnapshot()
  const self = snap.sessions.find(s => s.sid === selfSid)
  const candidates = snap.sessions
    .filter(
      s =>
        s.sid !== selfSid &&
        (!self?.projectLabel || s.projectLabel === self.projectLabel),
    )
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, CANDIDATE_LIMIT)
  return {
    project: self?.projectLabel ?? '（未归属项目）',
    rows: candidates.map(s => ({
      sid: s.sid,
      title: s.title,
      updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : null,
      state: typeof s.state === 'string' ? s.state : null,
      address: null,
    })),
  }
}

/** 本地链路：同根转录 + 会话注册表（网关不在时的发现兜底） */
async function discoverLocally(
  selfSid: string,
): Promise<{ project: string; rows: PeerRow[] }> {
  const root = getProjectRoot()
  const [infos, registry] = await Promise.all([
    listSessionsImpl({ dir: root, limit: CANDIDATE_LIMIT * 3, includeWorktrees: false }),
    readRegistry(),
  ])
  const rows = infos
    .filter(info => info.sessionId !== selfSid)
    .sort((a, b) => b.lastModified - a.lastModified)
    .slice(0, CANDIDATE_LIMIT)
    .map(info => {
      const reg = registry.get(info.sessionId)
      const udsPath = feature('UDS_INBOX') ? reg?.socketPath : undefined
      return {
        sid: info.sessionId,
        title: reg?.name || info.customTitle || info.summary || '未命名会话',
        updatedAt: Number.isFinite(info.lastModified) ? info.lastModified : null,
        state: reg?.status ?? null,
        address: udsPath ? `uds:${udsPath}` : null,
      }
    })
  return { project: root, rows }
}

async function listPeers(query: string | undefined): Promise<ListPeersOutput> {
  const selfSid = getSessionId()
  let source: 'gateway' | 'local'
  let project: string
  let candidates: PeerRow[]
  try {
    ;({ project, rows: candidates } = await discoverViaGateway(selfSid))
    source = 'gateway'
  } catch {
    ;({ project, rows: candidates } = await discoverLocally(selfSid))
    source = 'local'
  }

  const q = (query ?? '').trim()
  const matches = q
    ? candidates.filter(
        r =>
          r.title.toLowerCase().includes(q.toLowerCase()) ||
          r.sid.toLowerCase().includes(q.toLowerCase()),
      )
    : candidates
  const matchRows = matches

  const lines: string[] = []
  const shown = matchRows.length > 0 ? matchRows : candidates
  if (q && matchRows.length === 0) {
    lines.push(`「${q}」没有命中的会话。当前 ${candidates.length} 个候选：`)
  } else if (q) {
    lines.push(`${candidates.length} 个候选会话中，匹配「${q}」的 ${matchRows.length} 个：`)
  } else {
    lines.push(`本项目最近 ${candidates.length} 个会话${source === 'local' ? '（本地发现，网关未连接）' : ''}：`)
  }
  for (const r of shown) {
    const addr = r.address ? ` · ${r.address}` : ''
    lines.push(`- ${r.title} — sid=${r.sid}（${formatTime(r.updatedAt)} · ${stateLabel(r.state)}${addr}）`)
  }
  lines.push(
    source === 'gateway'
      ? '用 SendMessage({"to": "<sid>", "message": "..."}) 发送。'
      : '网关未连接：Windows 上发给同根会话走文件箱；Linux/mac 用 address 的 uds: 地址。',
  )

  return {
    query: q || null,
    source,
    project,
    searched: candidates.length,
    matches: matchRows,
    candidates,
    message: lines.join('\n'),
  }
}

export const ListPeersTool = buildTool({
  name: LIST_PEERS_TOOL_NAME,
  searchHint: 'list peer Floria sessions and their sids (discovery for SendMessage)',
  maxResultSizeChars: 10_000,
  shouldDefer: true,
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  isEnabled() {
    return true
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return true
  },
  userFacingName() {
    return LIST_PEERS_TOOL_NAME
  },
  async description() {
    return LIST_PEERS_DESCRIPTION
  },
  async prompt() {
    return getListPeersPrompt()
  },
  async validateInput(input) {
    if (input.query !== undefined && input.query.trim().length === 0) {
      return { result: false, message: 'query must not be empty when provided', errorCode: 9 }
    }
    return { result: true }
  },
  async call(input) {
    try {
      return { data: await listPeers(input.query) }
    } catch (e) {
      return {
        data: {
          query: input.query ?? null,
          source: 'local' as const,
          project: '',
          searched: 0,
          matches: [],
          candidates: [],
          message: `会话发现失败：${errorMessage(e)}`,
        },
      }
    }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: output.message,
    }
  },
  renderToolUseMessage,
  renderToolResultMessage,
} satisfies ToolDef<InputSchema, ListPeersOutput>)
