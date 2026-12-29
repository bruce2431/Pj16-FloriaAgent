// Assistant-mode (KAIROS) built-in scheduled tasks.
//
// Installed once into <project>/.claude/scheduled_tasks.json when the
// assistant session starts. writeIfMissing semantics: an existing file is
// never touched, so a user-deleted built-in task stays deleted across
// restarts. All three are recurring + permanent (exempt from the 7-day
// recurring auto-expiry in cronScheduler).

import { existsSync } from 'fs'
import { assistantStorage } from './storage.js'
import { getCronFilePath, writeCronTasks, type CronTask } from '../utils/cronTasks.js'

export const ASSISTANT_TASK_IDS = {
  catchUp: 'catch-up',
  morningCheckin: 'morning-checkin',
  dream: 'dream',
} as const

export function buildAssistantBuiltinTasks(nowMs: number = Date.now()): CronTask[] {
  return [
    {
      id: ASSISTANT_TASK_IDS.catchUp,
      cron: '17 * * * *',
      prompt:
        '仅复查本会话中用户明确要求跟进的未完成事项。只读核对到期条件，有重要变化才通知。没有任务或变化时休眠。',
      createdAt: nowMs,
      recurring: true,
      permanent: true,
    },
    {
      id: ASSISTANT_TASK_IDS.morningCheckin,
      cron: '0 9 * * 1-5',
      prompt:
        '回顾本会话最近一天的记录与今日日程。有待办时以 SendUserMessage 汇总到期事项、阻塞与建议顺序，避免重复提醒。无待办则休眠。',
      createdAt: nowMs,
      recurring: true,
      permanent: true,
    },
    {
      id: ASSISTANT_TASK_IDS.dream,
      cron: '30 3 * * *',
      prompt: '/dream',
      createdAt: nowMs,
      recurring: true,
      permanent: true,
    },
  ]
}

/**
 * Install the built-in assistant tasks when scheduled_tasks.json is missing.
 * Returns true when the file was written, false when an existing file was
 * left untouched.
 */
export async function installAssistantCronTasks(
  dir?: string,
): Promise<boolean> {
  if (existsSync(getCronFilePath(dir))) return false
  const tasks = buildAssistantBuiltinTasks()
  const review = assistantStorage()?.preset === 'review'
  await writeCronTasks(review ? tasks.filter(task => task.id !== ASSISTANT_TASK_IDS.dream) : tasks, dir)
  return true
}
