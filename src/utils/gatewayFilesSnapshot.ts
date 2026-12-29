/**
 * web 摘要浮层数据源（与 usage-state 同链：CLI 算、网关只传输）：
 * - pasted = 本会话用户粘贴/上传的文件（<会话根>/.claude/file-cache/<会话 id>/ 下的文件）
 * - newFiles = 本会话通过 send_user_file 投递给用户的文件（新建文件组）
 * - subagents = 本会话子代理清单（subagents/** 落盘的 .meta.json + 运行中任务）
 * 路径统一转成相对 cwd，web 直接展示。整份快照无状态，重连补发一次即可。
 * 子代理转录不随快照下发：web 点开某条时按需经网关 GET /gateway/subagent 向本进程拉取。
 */
import { createHash } from 'crypto'
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'path'
import { getSessionId } from '../bootstrap/state.js'
import { SEND_USER_FILE_TOOL_NAME } from '../tools/SendUserFileTool/prompt.js'
import type { Message } from '../types/message.js'
import { getCwd } from './cwd.js'
import { getPortableRoot } from './envUtils.js'
import { filterConversationForDisplay } from './conversationDisplay.js'
import { getSessionFileCacheDir } from './fileCache.js'
import type { FileStateCache } from './fileStateCache.js'
import { getAgentTranscriptPath, getProjectDir, getTranscriptPath } from './sessionStorage.js'
import { assistantStorage } from '../assistant/storage.js'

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

export type FilesStateTeammate = {
  agentId: string
  name: string
  agentType?: string
  color?: string
  status: 'running' | 'idle' | 'completed' | 'failed' | 'killed' | 'unknown'
  running: boolean
}

/** 后台任务清单：AppState.tasks 的 local_bash 运行中项（摘要「后台任务」组） */
export type FilesStateShell = {
  taskId: string
  command: string
  description: string
  kind: 'bash' | 'monitor'
  /** 任务状态（AppState.tasks 当前值；web 按此显示运行中/已完成/失败/已停止） */
  status: 'running' | 'completed' | 'failed' | 'killed'
  /** 派生：status === 'running' */
  running: boolean
  /** 输出文件绝对路径（TaskStateBase.outputFile）；web 经 /gateway/task-output 只读查看 */
  outputFile?: string
  /** 派生自任务的 agentId：子代理拉起的 shell 归属该代理 */
  agentId?: string
  startTime: number
}

export type FilesState = {
  pasted: string[]
  newFiles: string[]
  subagents: FilesStateSubagent[]
  teammates: FilesStateTeammate[]
  shells: FilesStateShell[]
  /** 本回合模型可见的插件/技能命令名（SkillTool 清单口径，见 REPL 侧派生） */
  plugins: string[]
}

/** buildFilesState 需要的任务子集（AppState.tasks 的 local_agent / in_process_teammate 项；其余类型忽略） */
export type FilesStateTaskLike = {
  type?: string
  agentId?: string
  agentType?: string
  description?: string
  status?: string
  error?: string
  isIdle?: boolean
  /** in_process_teammate：身份（agentId 形如 name@team） */
  identity?: { agentId?: string; agentName?: string; color?: string }
  /** in_process_teammate：当前选中的 agent 定义（取 agentType） */
  selectedAgent?: { agentType?: string }
  messages?: unknown[]
}

/** buildFilesState 需要的 teamContext 子集（成员名册；含 lead，渲染侧排除） */
export type FilesStateTeamContextLike = {
  leadAgentId?: string
  teammates?: Record<
    string,
    {
      name?: string
      agentType?: string
      color?: string
      spawnedAt?: number
      /** 组员所属项目根（跨 cwd 组员为其目标项目，与 lead 相同则省略） */
      cwd?: string
    }
  >
}

/** 路径相对基准根；越界（../ 或绝对路径）返回 null——web 按项目根解析必触 403，直接不收录。 */
function toRelativeInRoot(base: string, p: string): string | null {
  const rel = relative(base, p).replace(/\\/g, '/')
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || /^[A-Za-z]:\//.test(rel) || rel.startsWith('/')) {
    return null
  }
  return rel
}

function subagentsDir(): string {
  const transcript = getTranscriptPath()
  return join(dirname(transcript), basename(transcript, '.jsonl'), 'subagents')
}

/**
 * 跨 cwd 组员转录目录：组员在其目标项目根下按「leader 会话 id」落盘
 * （`<targetRoot>/.claude/projects/<sessionId>/subagents`），与 lead 项目不同。
 * 按名册成员 cwd 逐个推出，供磁盘扫描/按需读取共用；lead 自身项目已由
 * subagentsDir() 覆盖，跳过相同根与重复项。
 */
export function teammateProjectSubagentsDirs(
  teamContext?: FilesStateTeamContextLike,
): string[] {
  const dirs: string[] = []
  const seen = new Set<string>([resolve(getCwd())])
  const sessionId = getSessionId()
  for (const member of Object.values(teamContext?.teammates ?? {})) {
    const cwd = member?.cwd
    if (typeof cwd !== 'string' || !cwd) continue
    const root = resolve(cwd)
    if (seen.has(root)) continue
    seen.add(root)
    dirs.push(join(getProjectDir(root), sessionId, 'subagents'))
  }
  // Agent cwd 覆盖：同一会话 id 的子代理转录落在目标根的 .claude/projects/<sid>/subagents
  // （工作区根本身或任一项目根），不限于主会话 cwd 与组员名册。目录清单按 sid 缓存，避免每次快照全量 readdir。
  try {
    const key = `${getPortableRoot()}|${sessionId}`
    const hit = crossCwdSubagentDirCache.get(key)
    const crossDirs = hit && Date.now() - hit.at < CROSS_CWD_DIR_TTL_MS
      ? hit.dirs
      : scanCrossCwdSubagentDirs(sessionId)
    const dirKeys = new Set(dirs.map((d) => resolve(d)))
    for (const dir of crossDirs) {
      const k = resolve(dir)
      if (dirKeys.has(k)) continue
      dirKeys.add(k)
      dirs.push(dir)
    }
  } catch {
    /* 便携根不可得：保持既有目录 */
  }
  return dirs
}

const CROSS_CWD_DIR_TTL_MS = 15_000
const crossCwdSubagentDirCache = new Map<string, { at: number; dirs: string[] }>()

function scanCrossCwdSubagentDirs(sessionId: string): string[] {
  const out: string[] = []
  try {
    const portable = getPortableRoot()
    const candidates = [join(portable, '.claude', 'projects', sessionId, 'subagents')]
    for (const ent of readdirSync(portable, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue
      candidates.push(join(portable, ent.name, '.claude', 'projects', sessionId, 'subagents'))
    }
    for (const dir of candidates) {
      if (existsSync(dir)) out.push(dir)
    }
    const key = `${portable}|${sessionId}`
    crossCwdSubagentDirCache.set(key, { at: Date.now(), dirs: out })
  } catch {
    /* 便携根不可得：空清单 */
  }
  return out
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

type DiskSubagent = {
  agentId: string
  agentType: string
  description: string
  mtime: number
  file: string
  /** 组员转录（sidechain 文件，首条 user 内容是 <teammate-message>） */
  isTeammate: boolean
}

/** 读文件头部若干字节（判定组员转录用，避免整文件读入）。 */
function readFileHead(file: string, bytes = 4096): string {
  try {
    const fd = openSync(file, 'r')
    try {
      const buf = Buffer.alloc(bytes)
      const n = readSync(fd, buf, 0, bytes, 0)
      return buf.subarray(0, n).toString('utf8')
    } finally {
      closeSync(fd)
    }
  } catch {
    return ''
  }
}

/** 读 subagents/** 的 .meta.json：agentType/description 是唯一落盘来源（任务表会被回收）。 */
function collectDiskSubagents(extraDirs: readonly string[] = []): DiskSubagent[] {
  const out: DiskSubagent[] = []
  const files = listAgentTranscripts(subagentsDir())
  for (const dir of extraDirs) {
    for (const file of listAgentTranscripts(dir)) files.push(file)
  }
  for (const file of files) {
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
      file,
      isTeammate: readFileHead(file).includes('<teammate-message'),
    })
  }
  return out
}

/**
 * 子代理清单：运行中任务（AppState.tasks）与落盘转录按 agentId 合并。
 * 任务状态优先（running/completed/failed/killed），落盘-only 视为 completed。
 */
/**
 * 组员转录以子代理 sidechain 文件落盘（meta.agentType = 组员名、无 description），
 * 与真正的子代理混在同一目录。按组员名 + 空描述剔除，避免「组员」与「子代理」重复列出。
 */
function isTeammateTranscript(
  agentType: string,
  description: string,
  teammateNames: ReadonlySet<string>,
): boolean {
  return !description && teammateNames.has(agentType)
}

function collectSubagents(
  disk: DiskSubagent[],
  tasks?: Record<string, unknown>,
  teammateNames: ReadonlySet<string> = new Set(),
): FilesStateSubagent[] {
  const byId = new Map<string, FilesStateSubagent & { mtime: number }>()
  for (const item of disk) {
    // 组员转录不归于子代理：按首条内容识别（任务表回收后 meta.agentType 仍是组员名）。
    if (item.isTeammate || isTeammateTranscript(item.agentType, item.description, teammateNames)) continue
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
    if (
      isTeammateTranscript(
        (typeof t.agentType === 'string' && t.agentType) || 'general-purpose',
        (typeof t.description === 'string' ? t.description : '') || byId.get(t.agentId)?.description || '',
        teammateNames,
      )
    )
      continue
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

/**
 * 组员清单：任务表里的 in_process_teammate（含进程内与 pane 后端注册的成员）+ 名册兜底。
 * 任务表是活状态来源（running/idle/error）；名册里没有任务记录的成员状态记 unknown，不臆断。
 * 排除 lead（teamContext.leadAgentId）——「组员」只看被拉起的成员。
 */
function collectTeammates(
  disk: DiskSubagent[],
  tasks?: Record<string, unknown>,
  teamContext?: FilesStateTeamContextLike,
): FilesStateTeammate[] {
  const leadId = teamContext?.leadAgentId
  const byId = new Map<string, FilesStateTeammate & { spawnedAt: number }>()
  for (const task of Object.values(tasks ?? {})) {
    if (!task || typeof task !== 'object') continue
    const t = task as FilesStateTaskLike
    if (t.type !== 'in_process_teammate') continue
    const agentId = t.identity?.agentId
    if (!agentId || agentId === leadId) continue
    let status: FilesStateTeammate['status'] = 'unknown'
    if (t.error) status = 'failed'
    else if (t.status === 'running') status = t.isIdle === true ? 'idle' : 'running'
    else if (t.status === 'completed' || t.status === 'failed' || t.status === 'killed') status = t.status
    byId.set(agentId, {
      agentId,
      name: t.identity?.agentName || agentId,
      agentType: (typeof t.selectedAgent?.agentType === 'string' && t.selectedAgent.agentType) || 'teammate',
      color: typeof t.identity?.color === 'string' ? t.identity.color : undefined,
      status,
      running: status === 'running',
      spawnedAt: typeof (t as { startTime?: unknown }).startTime === 'number' ? (t as { startTime: number }).startTime : 0,
    })
  }
  for (const [agentId, member] of Object.entries(teamContext?.teammates ?? {})) {
    if (!agentId || agentId === leadId || byId.has(agentId)) continue
    byId.set(agentId, {
      agentId,
      name: typeof member?.name === 'string' && member.name ? member.name : agentId,
      agentType: typeof member?.agentType === 'string' && member.agentType ? member.agentType : 'teammate',
      color: typeof member?.color === 'string' ? member.color : undefined,
      status: 'unknown',
      running: false,
      spawnedAt: typeof member?.spawnedAt === 'number' ? member.spawnedAt : 0,
    })
  }
  // 落盘兜底：任务表回收后成员只剩 sidechain 转录（meta.agentType=组员名，首条为
  // <teammate-message>）。按名字并入名册，状态记为 completed（转录存在即跑过）。
  for (const item of disk) {
    if (!item.isTeammate) continue
    const name = item.agentType
    if (!name || name === 'general-purpose') continue
    const dup = [...byId.values()].some((t) => t.name === name)
    if (dup) continue
    byId.set(name, {
      agentId: name,
      name,
      agentType: 'teammate',
      status: 'completed',
      running: false,
      spawnedAt: item.mtime,
    })
  }
  const rank = (s: FilesStateTeammate['status']) => (s === 'running' ? 2 : s === 'idle' ? 1 : 0)
  return [...byId.values()]
    .sort((a, b) => rank(b.status) - rank(a.status) || b.spawnedAt - a.spawnedAt)
    .slice(0, 50)
    .map(({ spawnedAt: _spawnedAt, ...rest }) => rest)
}

/**
 * 后台任务清单：收 local_bash 的全部已知状态项（运行中 + 已完成/失败/已停止，取自 AppState.tasks，
 * 表内被回收后自然消失）。运行中排前，其余按启动时间倒序。
 */
function collectShells(tasks?: Record<string, unknown>): FilesStateShell[] {
  const out: FilesStateShell[] = []
  for (const task of Object.values(tasks ?? {})) {
    if (!task || typeof task !== 'object') continue
    const t = task as {
      type?: unknown
      id?: unknown
      status?: unknown
      command?: unknown
      description?: unknown
      kind?: unknown
      agentId?: unknown
      startTime?: unknown
    }
    if (t.type !== 'local_bash') continue
    const status =
      t.status === 'running' || t.status === 'completed' || t.status === 'failed' || t.status === 'killed'
        ? t.status
        : null
    if (!status) continue
    const taskId = typeof t.id === 'string' ? t.id : ''
    if (!taskId) continue
    const rawOutput = typeof (t as { outputFile?: unknown }).outputFile === 'string' ? (t as { outputFile: string }).outputFile : ''
    const outputFile = /[\\/]\.claude[\\/]tasks[\\/][^\\/]+[\\/][A-Za-z0-9_-]+\.output$/.test(rawOutput) ? rawOutput : undefined
    out.push({
      taskId,
      command: typeof t.command === 'string' ? t.command : '',
      description: typeof t.description === 'string' ? t.description : '',
      kind: t.kind === 'monitor' ? 'monitor' : 'bash',
      status,
      running: status === 'running',
      outputFile,
      agentId: typeof t.agentId === 'string' && t.agentId ? t.agentId : undefined,
      startTime: typeof t.startTime === 'number' ? t.startTime : 0,
    })
  }
  return out
    .sort((a, b) => (b.running ? 1 : 0) - (a.running ? 1 : 0) || b.startTime - a.startTime)
    .slice(0, 30)
}

// 内容哈希缓存（path → mtime:size + sha1）：同一附件每块消息刷新都会重算，命中即免读盘。
const pastedHashCache = new Map<string, { key: string; hash: string }>()

function fileContentHash(file: string): string | null {
  try {
    const st = statSync(file)
    const key = `${st.mtimeMs}:${st.size}`
    const cached = pastedHashCache.get(file)
    if (cached && cached.key === key) return cached.hash
    const hash = createHash('sha1').update(readFileSync(file)).digest('hex')
    pastedHashCache.set(file, { key, hash })
    return hash
  } catch {
    return null
  }
}

/**
 * 用户粘贴/上传的文件：本会话 file-cache 目录下的文件（粘贴图片 + 上传附件同目录）。
 * 同一图片会落两份同字节文件（CLI storeImages 的 <id>.<ext> + 网关上传的 <原名>-<时间戳>.<ext>），
 * 摘要按内容哈希去重，只留一份；优先保留原名不是纯数字 id 的那份。
 */
function collectPastedFiles(cwd: string): string[] {
  let entries
  try {
    entries = readdirSync(getSessionFileCacheDir(), { withFileTypes: true })
  } catch {
    return []
  }
  const files = entries
    .filter((e) => e.isFile() && !e.name.startsWith('.'))
    .map((e) => ({ name: e.name, abs: join(getSessionFileCacheDir(), e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const byHash = new Map<string, { name: string; abs: string }>()
  const kept: { name: string; abs: string }[] = []
  for (const f of files) {
    const hash = fileContentHash(f.abs)
    if (!hash) {
      kept.push(f)
      continue
    }
    const prev = byHash.get(hash)
    if (!prev) {
      byHash.set(hash, f)
      kept.push(f)
      continue
    }
    const isNumericId = (name: string) => /^\d+\.[^.]+$/.test(name)
    if (isNumericId(prev.name) && !isNumericId(f.name)) {
      byHash.set(hash, f)
      kept[kept.indexOf(prev)] = f
    }
  }
  return kept
    .map((f) => toRelativeInRoot(cwd, f.abs))
    .filter((p): p is string => !!p)
    .sort((a, b) => a.localeCompare(b))
}

/** 摘要/编辑页路径基准 = 会话所属项目根（<项目根>/.claude/projects 的上三级），与 web 侧 label 口径一致；
 *  会话 cwd 可能深于项目根（如 <项目>/Floria/src/...），cwd 相对路径在 web 按项目根解析会越界。 */
function transcriptProjectRoot(): string | null {
  try {
    if (assistantStorage()) return getPortableRoot()
    return dirname(dirname(dirname(getTranscriptPath())))
  } catch {
    return null
  }
}

/**
 * 摘要「新建文件」：转录里成功执行的 send_user_file 调用 input.files。
 * 只认已配对且未报错的 tool_result；路径按工具调用时 cwd 绝对化后转项目根相对路径。
 */
function collectSentFiles(
  messages: readonly Message[],
  cwd: string,
  base: string,
): string[] {
  const uses = new Map<string, string[]>()
  const results = new Map<string, boolean>()
  for (const raw of messages as unknown[]) {
    if (!raw || typeof raw !== 'object') continue
    const msg = raw as {
      type?: unknown
      message?: { content?: unknown }
    }
    const content = msg.message?.content
    if (!Array.isArray(content)) continue
    for (const b of content) {
      if (!b || typeof b !== 'object') continue
      const block = b as {
        type?: unknown
        id?: unknown
        name?: unknown
        input?: unknown
        tool_use_id?: unknown
        is_error?: unknown
      }
      if (
        msg.type === 'assistant' &&
        block.type === 'tool_use' &&
        block.name === SEND_USER_FILE_TOOL_NAME &&
        typeof block.id === 'string'
      ) {
        const files = (block.input as { files?: unknown } | undefined)?.files
        if (Array.isArray(files)) {
          uses.set(
            block.id,
            files.filter((f): f is string => typeof f === 'string' && !!f),
          )
        }
      } else if (
        msg.type === 'user' &&
        block.type === 'tool_result' &&
        typeof block.tool_use_id === 'string'
      ) {
        results.set(block.tool_use_id, block.is_error === true)
      }
    }
  }
  const byPath = new Set<string>()
  for (const [id, files] of uses) {
    if (!results.has(id) || results.get(id) === true) continue
    for (const f of files) {
      const abs = isAbsolute(f) ? f : resolve(cwd, f)
      const path = toRelativeInRoot(base, abs)
      if (path) byPath.add(path)
    }
  }
  return [...byPath].sort((a, b) => a.localeCompare(b))
}

export function buildFilesState(
  messages: readonly Message[],
  cwd: string,
  tasks?: Record<string, unknown>,
  teamContext?: FilesStateTeamContextLike,
  plugins?: readonly string[],
): FilesState {
  const base = transcriptProjectRoot() || cwd
  const pasted = collectPastedFiles(base)
  const newFiles = collectSentFiles(messages, cwd, base)
  const disk = collectDiskSubagents(teammateProjectSubagentsDirs(teamContext))
  const teammates = collectTeammates(disk, tasks, teamContext)
  const teammateNames = new Set(teammates.map((t) => t.name).filter((n): n is string => !!n))
  const pluginNames = [...new Set((plugins ?? []).filter((n) => typeof n === 'string' && n))].sort((a, b) =>
    a.localeCompare(b),
  )
  return {
    pasted,
    newFiles,
    subagents: collectSubagents(disk, tasks, teammateNames),
    teammates,
    shells: collectShells(tasks),
    plugins: pluginNames,
  }
}

const MAX_AGENT_TRANSCRIPT_BYTES = 50 * 1024 * 1024
const MAX_AGENT_DISPLAY_MESSAGES = 200
const MAX_AGENT_DISPLAY_BYTES = 2 * 1024 * 1024

/** 定位某子代理的转录文件：先按默认目录、再按 in-process 子目录映射，最后递归兜底（含跨 cwd 组员目录）。 */
function findAgentTranscript(agentId: string, extraDirs: readonly string[] = []): string | null {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(agentId)) return null
  try {
    const direct = getAgentTranscriptPath(agentId as never)
    if (existsSync(direct)) return direct
  } catch {
    /* ignore */
  }
  const dirs = [subagentsDir(), ...extraDirs]
  for (const dir of dirs) {
    const hit = listAgentTranscripts(dir).find((p) => basename(p) === `agent-${agentId}.jsonl`)
    if (hit) return hit
  }
  return null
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
export function readSubagentTranscript(
  agentId: string,
  extraDirs: readonly string[] = [],
): SubagentTranscript | null {
  const file = findAgentTranscript(agentId, extraDirs)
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
  const { messages, truncated } = projectDisplayMessages(records)
  return { agentId, agentType, description, messages, truncated }
}

/** 行文本 → 转录记录（user/assistant/attachment/system）。 */
function parseRecords(text: string): unknown[] {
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
  return records
}

const TEAMMATE_MSG_RE = /<teammate-message\b([^>]*)>([\s\S]*?)<\/teammate-message>/g

/**
 * 组员消息体把组长/成员的来信包在 <teammate-message …> 里；web 直接显示会是一坨标签。
 * 展示前改写为「【来自 xxx · 摘要】正文」，让组长发的消息可读。
 */
function rewriteTeammateDisplays(messages: unknown[]): unknown[] {
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue
    const msg = m as { role?: unknown; blocks?: unknown }
    if (msg.role !== 'user' || !Array.isArray(msg.blocks)) continue
    for (const b of msg.blocks) {
      if (!b || typeof b !== 'object') continue
      const block = b as { kind?: unknown; text?: unknown }
      if (block.kind !== 'text' || typeof block.text !== 'string') continue
      block.text = block.text.replace(TEAMMATE_MSG_RE, (_all, attrs: string, body: string) => {
        const from = /teammate_id="([^"]*)"/.exec(attrs)?.[1] || '组员'
        const summary = /summary="([^"]*)"/.exec(attrs)?.[1] || ''
        const text = String(body || '').trim()
        return `【来自 ${from}${summary ? ' · ' + summary : ''}】\n${text}`
      })
    }
  }
  return messages
}

/**
 * 组员转录（磁盘兜底）：任务表回收后，组员每次 run 仍以 sidechain 文件落盘在 subagents/**，
 * meta.agentType = 组员名、首条 user 为 <teammate-message>。按组员名汇总该成员全部转录，
 * 按文件 mtime 顺序拼接后投影（尾部 200 条 / 2MB 截断）。
 */
export function readTeammateTranscriptFromDisk(
  agentId: string,
  extraDirs: readonly string[] = [],
): SubagentTranscript | null {
  const name = agentId.includes('@') ? agentId.slice(0, agentId.indexOf('@')) : agentId
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(name)) return null
  const files: Array<{ file: string; mtime: number }> = []
  for (const item of collectDiskSubagents(extraDirs)) {
    if (!item.isTeammate || item.agentType !== name) continue
    files.push({ file: item.file, mtime: item.mtime })
  }
  if (!files.length) return null
  files.sort((a, b) => a.mtime - b.mtime)
  const records: unknown[] = []
  for (const { file } of files) {
    try {
      if (statSync(file).size > MAX_AGENT_TRANSCRIPT_BYTES) continue
      records.push(...parseRecords(readFileSync(file, 'utf8')))
    } catch {
      /* 单文件坏掉不影响其余 */
    }
    if (records.length > 5000) records.splice(0, records.length - 5000)
  }
  const { messages, truncated } = projectDisplayMessages(records)
  return {
    agentId,
    agentType: 'teammate',
    description: name,
    messages: rewriteTeammateDisplays(messages),
    truncated,
  }
}

/** 转录投影 + 尾部窗口（200 条 / 2MB，超出从头部丢弃并标记 truncated）。 */
function projectDisplayMessages(records: unknown[]): { messages: unknown[]; truncated: boolean } {
  const display = filterConversationForDisplay(records as never, 'transcript')
  let truncated = display.length > MAX_AGENT_DISPLAY_MESSAGES
  let messages = display.slice(-MAX_AGENT_DISPLAY_MESSAGES)
  while (messages.length > 1 && Buffer.byteLength(JSON.stringify(messages), 'utf8') > MAX_AGENT_DISPLAY_BYTES) {
    messages = messages.slice(1)
    truncated = true
  }
  return { messages, truncated }
}

/**
 * 组员转录（进程内队友）：消息不在 subagents/** 落盘（每次 runAgent 用临时 agentId），
 * 权威源 = AppState.tasks 里该组员任务的 messages 镜像（上限 TEAMMATE_MESSAGES_UI_CAP 条）。
 * 找不到该组员任务时返回 null，由调用方回落磁盘子代理查找。
 */
export function readTeammateTranscriptFromTasks(
  agentId: string,
  tasks?: Record<string, unknown>,
): SubagentTranscript | null {
  for (const task of Object.values(tasks ?? {})) {
    if (!task || typeof task !== 'object') continue
    const t = task as FilesStateTaskLike
    if (t.type !== 'in_process_teammate' || t.identity?.agentId !== agentId) continue
    const raw = Array.isArray(t.messages) ? t.messages : []
    // 只保留带 type 的转录记录（与磁盘侧同一过滤口径）。
    const records = raw.filter(
      (r): r is { type: string } =>
        !!r && typeof r === 'object' && ['user', 'assistant', 'attachment', 'system'].includes(String((r as { type?: unknown }).type)),
    )
    const { messages, truncated } = projectDisplayMessages(records)
    return {
      agentId,
      agentType: (typeof t.selectedAgent?.agentType === 'string' && t.selectedAgent.agentType) || 'teammate',
      description: t.identity?.agentName || agentId,
      messages: rewriteTeammateDisplays(messages),
      truncated,
    }
  }
  return null
}
