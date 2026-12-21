// Assistant-mode (KAIROS) built-in scheduled tasks.
//
// Installed once into <project>/.claude/scheduled_tasks.json when the
// assistant session starts. writeIfMissing semantics: an existing file is
// never touched, so a user-deleted built-in task stays deleted across
// restarts. All three are recurring + permanent (exempt from the 7-day
// recurring auto-expiry in cronScheduler).

import { existsSync } from 'fs'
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
        'Review what changed or arrived in the current workspace since your last check; act on what you can, and report only what needs my follow-up. When the workspace is a code repository, also check new commits, pull requests awaiting my review, and failing CI. Summarize only; do not change workspace files for this check.',
      createdAt: nowMs,
      recurring: true,
      permanent: true,
    },
    {
      id: ASSISTANT_TASK_IDS.morningCheckin,
      cron: '0 9 * * 1-5',
      prompt:
        'Review the last 24 hours of changes in the current workspace and yesterday\'s daily log; list what needs my follow-up and what to do first today. When the workspace is a code repository, also cover new commits, pull requests awaiting my review, and failing CI. Report the brief with SendUserMessage.',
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
  await writeCronTasks(buildAssistantBuiltinTasks(), dir)
  return true
}
