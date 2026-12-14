import { getFeatureValue_CACHED_MAY_BE_STALE } from '../services/analytics/growthbook.js'
import { isEnvTruthy } from './envUtils.js'

/**
 * Centralized runtime check for agent teams/teammate features.
 * This is the single gate that should be checked everywhere teammates
 * are referenced (prompts, code, tools isEnabled, UI, etc.).
 *
 * Ant builds: always enabled.
 * External builds: enabled by default（Floria 定案）；显式把
 * CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS 设为 0/false 才关闭，仍受 GrowthBook
 * gate 'tengu_amber_flint' killswitch 约束。
 */
export function isAgentSwarmsEnabled(): boolean {
  // Ant: always on
  if (process.env.USER_TYPE === 'ant') {
    return true
  }

  // External: 默认开启；仅显式关闭值生效
  const optIn = process.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS
  if (optIn !== undefined && !isEnvTruthy(optIn)) {
    return false
  }

  // Killswitch — always respected for external users
  if (!getFeatureValue_CACHED_MAY_BE_STALE('tengu_amber_flint', true)) {
    return false
  }

  return true
}
