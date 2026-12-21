import { homedir } from 'os'
import { join } from 'path'
import { useEffect } from 'react'
import { getKairosActive } from '../../bootstrap/state.js'
import type { LocalJSXCommandContext, LocalJSXCommandOnDone } from '../../types/command.js'
import type { ToolUseContext } from '../../Tool.js'

type Props = {
  defaultDir: string
  onInstalled: (dir: string) => void
  onCancel: () => void
  onError: (message: string) => void
}

export async function computeDefaultInstallDir(): Promise<string> {
  return join(homedir(), '.claude', 'assistant')
}

export function NewInstallWizard({ onCancel }: Props) {
  useEffect(() => {
    onCancel()
  }, [onCancel])

  return null
}

/**
 * /assistant command implementation.
 * Reports the session's assistant-mode status; activation is decided at
 * startup (--assistant / settings) before the REPL boots.
 */
export async function call(
  onDone: LocalJSXCommandOnDone,
  _context: ToolUseContext & LocalJSXCommandContext,
  _args: string,
): Promise<React.ReactNode> {
  onDone(
    getKairosActive()
      ? 'Assistant mode is active in this session.'
      : 'Assistant mode is inactive. Start the session with --assistant (global-root gateway sessions do this automatically).',
    { display: 'system' },
  )
  return null
}
