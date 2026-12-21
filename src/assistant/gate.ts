import { feature } from 'bun:bundle'

/**
 * Runtime gate for KAIROS features.
 *
 * Upstream pairs this with the tengu_kairos_assistant GrowthBook flag as a
 * remote kill switch; this fork has no GrowthBook backend, so the gate
 * reduces to the build-time feature flag.
 *
 * Called by main.tsx BEFORE setKairosActive(true) — must NOT check
 * kairosActive (that would deadlock: gate needs active, active needs gate).
 */
export async function isKairosEnabled(): Promise<boolean> {
  if (!feature('KAIROS')) {
    return false
  }
  return true
}
