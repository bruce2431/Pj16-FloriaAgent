/**
 * web 摘要浮层数据源（与 usage-state 同链：CLI 算、网关只传输）：
 * - files = 上下文文件（FileStateCache 的键，与 /files 命令同源）
 * - changed = 本会话文件变更（转录 toolUseResult 聚合，与 /diff 回合视图同一套抽取规则）
 * - subagents = 本会话子代理清单（subagents/** 落盘的 .meta.json + 运行中任务）
 * 路径统一转成相对 cwd，web 直接展示。整份快照无状态，重连补发一次即可。
 * 子代理转录不随快照下发：web 点开某条时按需经网关 GET /gateway/subagent 向本进程拉取。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'fs'
import { basename, dirname, join, relative } from 'path'
import { collectChangedFiles } from '../hooks/useTurnDiffs.js'
import type { Message } from '../types/message.js'
import { filterConversationForDisplay } from './conversationDisplay.js'
import { cacheKeys, type FileStateCache } from './fileStateCache.js'
import { getAgentTranscriptPath, getTranscriptPath } from './sessionStorage.js'

export type FilesStateChanged = {
  path: string
  added: number
  removed: number
  isNew: boolean
}

export type FilesStateSubagent = {
  agentId: string
  /** 代理类型（Explore / general-purpose …）；running 任务取 AppState 任务定义 */
  agentType: string
  description: string
  /** 任务状态未知时回落 unknown（磁盘-only 视为 completed） */
  status: 'running' | 'completed' | 'failed' | 'killed' | 'unknown'
  /** 派生：status === 'running' */
  running: boolean
}

export type FilesState = {
  files: string[]
  changed: FilesStateChanged[]
  subagents: FilesStateSubagent[]
}

/** buildFilesState 需要的任务子集（AppState.tasks 的 local_agent 项；其余类型忽略） */
export type FilesStateTaskLike = {
  type?: string
  agentId?: string
  agentType?: string
  description?: string
  status?: string
}

function toRelative(cwd: string, p: string): string {
  // Windows 相对路径回退为 /（与消息流文件 chip / @ 提及同一写法）
  return (relative(cwd, p) || '.').replace(/\\/g, '/')
}

function subagentsDir(): string {
  const transcript = getTranscriptPath()
  return join(dirname(transcript), basename(transcript, '.jsonl'), 'subagents')
}

/** 递归列出 subagents/** 下的 *.jsonl（workflow 子代理在更深层）。 */
function listAgentTranscripts(dir: string, out: string[] = []): string[] {
  if (out.length >= 200 || !existsSync(dir)) return out
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) listAgentTranscripts(path, out)
    else if (entry.isFile() && entry.name.startsWith('agent-') && entry.name.endsWith('.jsonl')) out.push(path)
  }
  return out
}

type DiskSubagent = { agentId: string; agentType: string; description: string; mtime: number }

/** 读 subagents/** 的 .meta.json：agentType/description 是唯一落盘来源（任务表会被回收）。 */
function collectDiskSubagents(): DiskSubagent[] {
  const out: DiskSubagent[] = []
  for (const file of listAgentTranscripts(subagentsDir())) {
    const agentId = basename(file).slice('agent-'.length, -'.jsonl'.length)
    if (!agentId) continue
    let meta: { agentType?: unknown; description?: unknown } = {}
    try {
      const raw = readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) meta = parsed as typeof meta
    } catch {
      /* 元数据缺失/半写：仍列出，类型回落 general-purpose */
    }
    let mtime = 0
    try {
      mtime = statSync(file).mtimeMs
    } catch {
      /* 忽略 */
    }
    out.push({
      agentId,
      agentType: typeof meta.agentType === 'string' && meta.agentType ? meta.agentType : 'general-purpose',
      description: typeof meta.description === 'string' ? meta.description : '',
      mtime,
    })
  }
  return out
}

/**
 * 子代理清单：运行中任务（AppState.tasks）与落盘转录按 agentId 合并。
 * 任务状态优先（running/completed/failed/killed），落盘-only 视为 completed。
 */
function collectSubagents(tasks?: Record<string, unknown>): FilesStateSubagent[] {
  const byId = new Map<string, FilesStateSubagent & { mtime: number }>()
  for (const item of collectDiskSubagents()) {
    byId.set(item.agentId, {
      agentId: item.agentId,
      agentType: item.agentType,
      description: item.description,
      status: 'completed',
      running: false,
      mtime: item.mtime,
    })
  }
  for (const task of Object.values(tasks ?? {})) {
    if (!task || typeof task !== 'object') continue
    const t = task as FilesStateTaskLike
    if (t.type !== 'local_agent' || !t.agentId || t.agentType === 'main-session') continue
    // 任务表里的已知状态直接采用；其余（pending/未识别）一律 unknown，不臆断为 completed。
    let status: FilesStateSubagent['status'] = 'unknown'
    if (t.status === 'running' || t.status === 'completed' || t.status === 'failed' || t.status === 'killed') {
      status = t.status
    }
    const prev = byId.get(t.agentId)
    byId.set(t.agentId, {
      agentId: t.agentId,
      agentType: (typeof t.agentType === 'string' && t.agentType) || prev?.agentType || 'general-purpose',
      description: (typeof t.description === 'string' && t.description) || prev?.description || '',
      status,
      running: status === 'running',
      mtime: prev?.mtime ?? 0,
    })
  }
  return [...byId.values()]
    .sort((a, b) => {
      const ar = a.running ? 1 : 0
      const br = b.running ? 1 : 0
      return br - ar || b.mtime - a.mtime
    })
    .slice(0, 50)
    .map(({ mtime: _mtime, ...rest }) => rest)
}

export function buildFilesState(
  messages: readonly Message[],
  readFileState: FileStateCache,
  cwd: string,
  tasks?: Record<string, unknown>,
): FilesState {
  const files = cacheKeys(readFileState).map((p) => toRelative(cwd, p))
  files.sort((a, b) => a.localeCompare(b))
  const changed = collectChangedFiles(messages)
    .map((c) => ({
      path: toRelative(cwd, c.filePath),
      added: c.linesAdded,
      removed: c.linesRemoved,
      isNew: c.isNewFile,
    }))
    .sort((a, b) => a.path.localeCompare(b.path))
  return { files, changed, subagents: collectSubagents(tasks) }
}

const MAX_AGENT_TRANSCRIPT_BYTES = 50 * 1024 * 1024
const MAX_AGENT_DISPLAY_MESSAGES = 200
const MAX_AGENT_DISPLAY_BYTES = 2 * 1024 * 1024

/** 定位某子代理的转录文件：先按默认目录、再按 in-process 子目录映射，最后递归兜底。 */
function findAgentTranscript(agentId: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(agentId)) return null
  try {
    const direct = getAgentTranscriptPath(agentId as never)
    if (existsSync(direct)) return direct
  } catch {
    /* ignore */
  }
  const hit = listAgentTranscripts(subagentsDir()).find((p) => basename(p) === `agent-${agentId}.jsonl`)
  return hit ?? null
}

export type SubagentTranscript = {
  agentId: string
  agentType: string
  description: string
  messages: unknown[]
  truncated: boolean
}

/**
 * 按需读取子代理转录并投影成 web 展示结构（与主会话同一份 filterConversationForDisplay）。
 * 上限 200 条 / 2MB，超出从头部丢弃并标记 truncated（尾部是用户最关心的最新进展）。
 * 元数据取同名 .meta.json；status 由网关按该会话最新 files-state 补（磁盘-only 视为 completed）。
 */
export function readSubagentTranscript(agentId: string): SubagentTranscript | null {
  const file = findAgentTranscript(agentId)
  if (!file) return null
  let text: string
  try {
    if (statSync(file).size > MAX_AGENT_TRANSCRIPT_BYTES) return null
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  let agentType = 'general-purpose'
  let description = ''
  try {
    const raw = readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')
    const meta: unknown = JSON.parse(raw)
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      const m = meta as { agentType?: unknown; description?: unknown }
      if (typeof m.agentType === 'string' && m.agentType) agentType = m.agentType
      if (typeof m.description === 'string') description = m.description
    }
  } catch {
    /* 元数据缺失/半写：沿用默认类型 */
  }
  const records: unknown[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const record: unknown = JSON.parse(line)
      if (record && typeof record === 'object') {
        const type = (record as { type?: unknown }).type
        if (type === 'user' || type === 'assistant' || type === 'attachment' || type === 'system') {
          records.push(record)
        }
      }
    } catch {
      /* 半行忽略 */
    }
  }
  const display = filterConversationForDisplay(records as never, 'transcript')
  let truncated = display.length > MAX_AGENT_DISPLAY_MESSAGES
  let messages = display.slice(-MAX_AGENT_DISPLAY_MESSAGES)
  while (messages.length > 1 && Buffer.byteLength(JSON.stringify(messages), 'utf8') > MAX_AGENT_DISPLAY_BYTES) {
    messages = messages.slice(1)
    truncated = true
  }
  return { agentId, agentType, description, messages, truncated }
}
