import { feature } from 'bun:bundle'

/**
 * Runtime gate for the /assistant command visibility.
 *
 * Build-time feature('KAIROS') only — see assistant/gate.ts for why the
 * GrowthBook layer is dropped in this fork.
 *
 * Does NOT require kairosActive — the /assistant command is visible
 * before activation so users can inspect assistant mode status.
 */
export function isAssistantEnabled(): boolean {
  if (!feature('KAIROS')) {
    return false
  }
  return true
}
