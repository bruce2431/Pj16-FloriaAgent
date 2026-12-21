import { randomUUID } from 'crypto'
import { onSessionSwitch } from '../../bootstrap/state.js'
import type { Message } from '../../types/message.js'

/**
 * Port of codex-rs/core/src/state/auto_compact_window.rs +
 * session/context_window.rs.
 *
 * Tracks rolling context-window generations. Each successful compaction
 * advances the window; the auto-compact token budget can be scoped either to
 * the full active context (`total`) or only to the growth since the window's
 * prefill baseline (`body-after-prefix`).
 */

export type AutoCompactWindowIds = {
  firstWindowId: string
  previousWindowId: string | null
  windowId: string
}

export type AutoCompactWindowMetadata = {
  windowNumber: number
  windowIds: AutoCompactWindowIds
  prefillInputTokens: number | null
  prefillSource: 'server' | 'estimated' | null
}

export type AutoCompactTokenLimitScope = 'total' | 'body-after-prefix'

export type AutoCompactWindowSnapshot = {
  prefillInputTokens: number | null
}

type AutoCompactWindowPrefill =
  | { source: 'server'; tokens: number }
  | { source: 'estimated'; tokens: number }

export function newContextWindowId(): string {
  return randomUUID()
}

function newInitialIds(): AutoCompactWindowIds {
  const id = newContextWindowId()
  return { firstWindowId: id, previousWindowId: null, windowId: id }
}

let windowNumber = 0
let ids: AutoCompactWindowIds = newInitialIds()
let newContextWindowRequested = false
let prefillInputTokens: AutoCompactWindowPrefill | null = null
let tokenBudgetReminderDelivered = false
let autoCompactFallbackDelivered = false

// A session switch (/resume, /clear, --resume) starts a fresh window; resume
// paths restore the persisted generation right after via
// restoreAutoCompactWindowFromMessages().
onSessionSwitch(() => {
  resetAutoCompactWindow()
})

export function getAutoCompactWindowIds(): AutoCompactWindowIds {
  return ids
}

export function getAutoCompactWindowNumber(): number {
  return windowNumber
}

export function clearAutoCompactWindowPrefill(): void {
  prefillInputTokens = null
}

export function resetAutoCompactWindow(): void {
  windowNumber = 0
  ids = newInitialIds()
  newContextWindowRequested = false
  prefillInputTokens = null
  tokenBudgetReminderDelivered = false
  autoCompactFallbackDelivered = false
}

export function advanceAutoCompactWindow(
  nextWindowId: string = newContextWindowId(),
): { windowNumber: number; ids: AutoCompactWindowIds } {
  windowNumber += 1
  ids = {
    firstWindowId: ids.firstWindowId,
    previousWindowId: ids.windowId,
    windowId: nextWindowId,
  }
  newContextWindowRequested = false
  prefillInputTokens = null
  tokenBudgetReminderDelivered = false
  autoCompactFallbackDelivered = false
  return { windowNumber, ids }
}

export function restoreAutoCompactWindow(
  restoredWindowNumber: number,
  restoredIds: AutoCompactWindowIds,
): void {
  windowNumber = restoredWindowNumber
  ids = {
    firstWindowId: restoredIds.firstWindowId,
    previousWindowId: restoredIds.previousWindowId,
    windowId: restoredIds.windowId,
  }
}

export function claimTokenBudgetReminder(): boolean {
  if (tokenBudgetReminderDelivered) return false
  tokenBudgetReminderDelivered = true
  return true
}

export function claimAutoCompactFallback(): boolean {
  if (autoCompactFallbackDelivered) return false
  autoCompactFallbackDelivered = true
  return true
}

export function requestNewContextWindow(): void {
  newContextWindowRequested = true
}

export function takeNewContextWindowRequest(): boolean {
  const requested = newContextWindowRequested
  newContextWindowRequested = false
  return requested
}

/**
 * Record the request-input side of the first server usage sample. The sampled
 * output from that response is body growth and stays counted against the
 * scoped auto-compact budget.
 */
export function ensureServerObservedPrefillFromUsage(
  usage: { input_tokens?: number | null } | undefined,
): void {
  if (!usage || typeof usage.input_tokens !== 'number') return
  if (prefillInputTokens?.source === 'server') return
  prefillInputTokens = {
    source: 'server',
    tokens: Math.max(0, usage.input_tokens),
  }
}

export function setEstimatedPrefill(tokens: number): void {
  if (prefillInputTokens?.source === 'server') return
  prefillInputTokens = { source: 'estimated', tokens: Math.max(0, tokens) }
}

export function getAutoCompactWindowSnapshot(): AutoCompactWindowSnapshot {
  return { prefillInputTokens: prefillInputTokens?.tokens ?? null }
}

export function exportAutoCompactWindowMetadata(): AutoCompactWindowMetadata {
  return {
    windowNumber,
    windowIds: ids,
    prefillInputTokens: prefillInputTokens?.tokens ?? null,
    prefillSource: prefillInputTokens?.source ?? null,
  }
}

export function getAutoCompactTokenLimitScope(): AutoCompactTokenLimitScope {
  // Floria keeps `total` as the default (existing behavior); opt into the
  // codex-style body-after-prefix scope via env.
  return process.env.CLAUDE_CODE_AUTO_COMPACT_SCOPE === 'body-after-prefix'
    ? 'body-after-prefix'
    : 'total'
}

export type ContextWindowTokenStatus = {
  activeContextTokens: number
  autoCompactScopeTokens: number
  autoCompactScopeLimit: number | null
  fullContextWindowLimit: number | null
  baseWindowTokensRemaining: number | null
  autoCompactWindowPrefillTokens: number | null
  fullContextWindowLimitReached: boolean
  tokenLimitReached: boolean
  turnEndCompactionThresholdReached: boolean
}

export function getContextWindowTokenStatus(opts: {
  activeContextTokens: number
  autoCompactScopeLimit: number | null
  fullContextWindowLimit: number | null
  scope: AutoCompactTokenLimitScope
  fallbackBufferTokens?: number
  postTurnCompactionThresholdPercent?: number
}): ContextWindowTokenStatus {
  const {
    activeContextTokens,
    autoCompactScopeLimit,
    fullContextWindowLimit,
    scope,
    fallbackBufferTokens = 0,
    postTurnCompactionThresholdPercent = 0,
  } = opts

  let autoCompactScopeTokens: number
  let autoCompactWindowPrefillTokens: number | null = null
  if (scope === 'body-after-prefix') {
    const baseline = getAutoCompactWindowSnapshot().prefillInputTokens
    autoCompactWindowPrefillTokens = baseline
    autoCompactScopeTokens = Math.max(
      0,
      activeContextTokens - (baseline ?? activeContextTokens),
    )
  } else {
    autoCompactScopeTokens = activeContextTokens
  }

  const tokensRemaining = (limit: number | null): number | null =>
    limit === null ? null : Math.max(0, limit - activeContextTokens)
  const scopeRemaining = (limit: number | null): number | null =>
    limit === null ? null : Math.max(0, limit - autoCompactScopeTokens)
  const remainings = [
    scopeRemaining(autoCompactScopeLimit),
    tokensRemaining(fullContextWindowLimit),
  ].filter((v): v is number => v !== null)
  const baseWindowTokensRemaining =
    remainings.length > 0 ? Math.min(...remainings) : null

  const bufferedLimit =
    autoCompactScopeLimit === null
      ? null
      : autoCompactScopeLimit + fallbackBufferTokens
  const fullContextWindowLimitReached =
    fullContextWindowLimit !== null &&
    activeContextTokens >= fullContextWindowLimit
  const tokenLimitReached =
    (bufferedLimit !== null && autoCompactScopeTokens >= bufferedLimit) ||
    fullContextWindowLimitReached
  const turnEndCompactionThresholdReached =
    postTurnCompactionThresholdPercent > 0 &&
    (tokenLimitReached ||
      (fullContextWindowLimit !== null &&
        activeContextTokens * 100 >=
          fullContextWindowLimit * postTurnCompactionThresholdPercent))

  return {
    activeContextTokens,
    autoCompactScopeTokens,
    autoCompactScopeLimit,
    fullContextWindowLimit,
    baseWindowTokensRemaining,
    autoCompactWindowPrefillTokens,
    fullContextWindowLimitReached,
    tokenLimitReached,
    turnEndCompactionThresholdReached,
  }
}

/**
 * Restore window generation from the last compact boundary in a resumed
 * transcript; reset to a fresh initial window when none carries metadata.
 */
export function restoreAutoCompactWindowFromMessages(messages: Message[]): void {
  const boundary = messages.findLast(
    m =>
      m.type === 'system' &&
      (m as { subtype?: string }).subtype === 'compact_boundary' &&
      !!(m as { compactMetadata?: { windowIds?: unknown } }).compactMetadata
        ?.windowIds,
  ) as
    | {
        compactMetadata?: {
          windowNumber?: number
          windowIds?: AutoCompactWindowIds
          prefillInputTokens?: number | null
          prefillSource?: 'server' | 'estimated' | null
        }
      }
    | undefined
  const meta = boundary?.compactMetadata
  if (!meta?.windowIds) {
    resetAutoCompactWindow()
    return
  }
  restoreAutoCompactWindow(meta.windowNumber ?? 0, meta.windowIds)
  if (
    typeof meta.prefillInputTokens === 'number' &&
    (meta.prefillSource === 'server' || meta.prefillSource === 'estimated')
  ) {
    if (meta.prefillSource === 'server') {
      prefillInputTokens = {
        source: 'server',
        tokens: Math.max(0, meta.prefillInputTokens),
      }
    } else {
      prefillInputTokens = {
        source: 'estimated',
        tokens: Math.max(0, meta.prefillInputTokens),
      }
    }
  }
}
