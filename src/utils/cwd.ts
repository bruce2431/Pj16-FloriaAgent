import {
  getCwdState,
  getOriginalCwd,
  getSessionRootOverride,
  runWithSessionRoot,
} from '../bootstrap/state.js'

/**
 * Run a function with an overridden working directory for the current async context.
 * All calls to pwd()/getCwd() within the function (and its async descendants) will
 * return the overridden cwd instead of the global one. This enables concurrent
 * agents to each see their own working directory without affecting each other.
 */
export function runWithCwdOverride<T>(cwd: string, fn: () => T): T {
  // Merge with the enclosing override so a worktree cwd swap inside a
  // teammate context keeps that teammate's project/original roots.
  return runWithSessionRoot({ ...getSessionRootOverride(), cwd }, fn)
}

/**
 * Get the current working directory
 */
export function pwd(): string {
  return getSessionRootOverride()?.cwd ?? getCwdState()
}

/**
 * Get the current working directory or the original working directory if the current one is not available
 */
export function getCwd(): string {
  try {
    return pwd()
  } catch {
    return getOriginalCwd()
  }
}
