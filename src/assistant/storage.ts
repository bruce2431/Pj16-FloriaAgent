import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { getProjectRoot } from '../bootstrap/state.js'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import { validateUuid } from '../utils/uuid.js'

// setup 和 resume 尚未切换 getSessionId，按启动参数锁定本进程的会话。
type AssistantStorage = {
  sid: string
  preset: 'assistant' | 'followup' | 'review'
  projects: string
  sessionDir: string
}
let storage: AssistantStorage | undefined

export function assistantStorage(): AssistantStorage | undefined {
  return storage
}

function markerPath(sid: string): string {
  return join(getClaudeConfigHomeDir(), 'gateway', 'kairos', sid)
}

export function isAssistantSession(sid: string): boolean {
  return !!validateUuid(sid) && existsSync(markerPath(sid))
}

export function initializeAssistantStorage(sid: string, resume: boolean): void {
  if (!validateUuid(sid)) throw new Error('KAIROS 会话 ID 无效')
  const config = getClaudeConfigHomeDir()
  const dir = join(config, 'kairos', 'projects')
  const file = sid + '.jsonl'
  const marker = markerPath(sid)
  if (!existsSync(marker)) {
    if (resume || existsSync(join(config, 'projects', file))) {
      throw new Error('无法将普通会话切换为 KAIROS')
    }
    mkdirSync(join(config, 'gateway', 'kairos'), { recursive: true })
    writeFileSync(marker, 'assistant', { flag: 'wx' })
  }
  const preset = readFileSync(marker, 'utf8')
  const legacy = preset === '' && !existsSync(join(dir, file))
  if (existsSync(join(config, 'kairos', 'trash', file))) throw new Error('KAIROS 会话已删除')
  storage = {
    sid,
    preset: preset === 'followup' || preset === 'review' ? preset : 'assistant',
    projects: legacy ? join(config, 'projects') : dir,
    sessionDir: join(dir, sid),
  }
}

export function sessionInScope(sid: string): boolean {
  return storage ? sid === storage.sid : !isAssistantSession(sid)
}

export function getHistoryPath(): string {
  return storage
    ? join(getClaudeConfigHomeDir(), 'kairos', 'history.jsonl')
    : join(getProjectRoot(), '.claude', 'history.jsonl')
}
