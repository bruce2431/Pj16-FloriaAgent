import { readFileSync } from 'fs'
import { join } from 'path'
import { getKairosActive, getSessionId } from '../bootstrap/state.js'
import type { AppState } from '../state/AppStateStore.js'
import { formatAgentId } from '../utils/agentId.js'
import { getCwd } from '../utils/cwd.js'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import { assistantStorage } from './storage.js'
export { initializeAssistantStorage, isAssistantSession } from './storage.js'
import { TEAM_LEAD_NAME } from '../utils/swarm/constants.js'
import { setCliTeammateModeOverride } from '../utils/swarm/backends/teammateModeSnapshot.js'
import {
  getTeamFilePath,
  registerTeamForSessionCleanup,
  sanitizeName,
  writeTeamFileAsync,
  type TeamFile,
} from '../utils/swarm/teamHelpers.js'
import { assignTeammateColor } from '../utils/swarm/teammateLayoutManager.js'
import {
  ensureTasksDir,
  resetTaskList,
  setLeaderTeamName,
} from '../utils/tasks.js'

export {
  ASSISTANT_TASK_IDS,
  buildAssistantBuiltinTasks,
  installAssistantCronTasks,
} from './install.js'

let _assistantForced = false

/**
 * Whether the current session is in assistant (KAIROS) daemon mode.
 * True when activated by --assistant or already
 * activated by bootstrap (kairosActive set in main.tsx after gate check).
 */
export function isAssistantMode(): boolean {
  return _assistantForced || getKairosActive()
}

/**
 * Mark this session as forced assistant mode (--assistant flag).
 * Skips the gate check — the caller is pre-entitled.
 */
export function markAssistantForced(): void {
  _assistantForced = true
}

export function isAssistantForced(): boolean {
  return _assistantForced
}

/**
 * Pre-create an in-process team so Agent(name) can spawn teammates
 * without TeamCreate.
 *
 * Creates a session-scoped assistant team file and returns a full team
 * context object matching AppState.teamContext.
 */
export async function initializeAssistantTeam(): Promise<
  AppState['teamContext']
> {
  setCliTeammateModeOverride('in-process')

  const sessionId = assistantStorage()?.sid ?? getSessionId()
  const teamName = sanitizeName(`assistant-${sessionId.slice(0, 8)}`)
  const leadAgentId = formatAgentId(TEAM_LEAD_NAME, teamName)
  const teamFilePath = getTeamFilePath(teamName)
  const now = Date.now()
  const cwd = getCwd()
  const color = assignTeammateColor(leadAgentId)

  const teamFile: TeamFile = {
    name: teamName,
    description: 'Assistant mode in-process team',
    createdAt: now,
    leadAgentId,
    leadSessionId: sessionId,
    members: [
      {
        agentId: leadAgentId,
        name: TEAM_LEAD_NAME,
        agentType: 'assistant',
        color,
        joinedAt: now,
        tmuxPaneId: '',
        cwd,
        subscriptions: [],
        backendType: 'in-process',
      },
    ],
  }

  await writeTeamFileAsync(teamName, teamFile)
  registerTeamForSessionCleanup(teamName)
  await resetTaskList(teamName)
  await ensureTasksDir(teamName)
  setLeaderTeamName(teamName)

  return {
    teamName,
    teamFilePath,
    leadAgentId,
    selfAgentId: leadAgentId,
    selfAgentName: TEAM_LEAD_NAME,
    isLeader: true,
    selfAgentColor: color,
    teammates: {
      [leadAgentId]: {
        name: TEAM_LEAD_NAME,
        agentType: 'assistant',
        color,
        tmuxSessionName: 'in-process',
        tmuxPaneId: 'leader',
        cwd,
        spawnedAt: now,
      },
    },
  }
}

/**
 * Stable across restores. Keep the user's assistant.md as an optional addendum.
 */
export function getAssistantSystemPromptAddendum(): string {
  const profiles = {
    assistant: '通用助手。把目标拆成可验证的步骤，执行后核对实际结果。遇到阻塞时说明缺少什么和已完成的部分。',
    followup: '任务跟进。维护本会话的目标、截止时间、依赖与下一检查条件。每次唤醒先核实条件，报告重要变化。完成或取消后结束跟进，清理自己创建的相关提醒。',
    review: '只读巡检。限定在指定范围内检查，按影响列出异常、证据位置和建议。禁止修改被检查的文件、提交、发布或主动联系他人。',
  }
  const base = [
    '# Floria KAIROS',
    profiles[assistantStorage()?.preset ?? 'assistant'],
    '以本会话最近的用户指令为准。恢复后先核对历史中的完成证据、待办和取消记录，避免重复执行或问候。不要推测其他会话的任务。',
    '仅推进已授权的目标。对外发送、付费、删除或不可逆操作须有明确授权。定时唤醒本身不扩大权限。',
    '用 SendUserMessage 告知用户关键结果、需决定的问题和最终结论。无新进展时调用 Sleep，避免重复通知。用户新消息优先。',
    '按当地时间理解提醒，确认日期和时区。用 CronList 去重，按需使用 CronCreate 和 CronDelete。仅在工具确认后报告设置成功，说明进程离线时无法准点执行。',
  ].join('\n')
  try {
    const extra = readFileSync(
      join(getClaudeConfigHomeDir(), 'agents', 'assistant.md'),
      'utf-8',
    )
    return extra.trim() ? base + '\n\n' + extra : base
  } catch {
    return base
  }
}

/**
 * How assistant mode was activated. Used for diagnostics/analytics.
 * - 'daemon': via --assistant flag
 * - 'gate': via settings + gate check
 */
export function getAssistantActivationPath(): string | undefined {
  if (!isAssistantMode()) return undefined
  return _assistantForced ? 'daemon' : 'gate'
}
