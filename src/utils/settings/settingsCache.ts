import type { SettingSource } from './constants.js'
import type { SettingsJson } from './types.js'
import type { SettingsWithErrors, ValidationError } from './validation.js'

// Keyed by the effective project root: in-process teammates anchored to
// another project share this process, so a single global entry would hand
// them the leader's settings.
const sessionSettingsCache = new Map<string, SettingsWithErrors>()

export function getSessionSettingsCache(
  root: string,
): SettingsWithErrors | null {
  return sessionSettingsCache.get(root) ?? null
}

export function setSessionSettingsCache(
  root: string,
  value: SettingsWithErrors,
): void {
  sessionSettingsCache.set(root, value)
}

/**
 * Per-source cache for getSettingsForSource. Invalidated alongside the
 * merged sessionSettingsCache — same resetSettingsCache() triggers
 * (settings write, --add-dir, plugin init, hooks refresh). Keyed by
 * (project root, source) because project/local settings paths depend on
 * the effective root.
 */
const perSourceCache = new Map<string, SettingsJson | null>()

function perSourceKey(source: SettingSource, root: string): string {
  return `${root}\u0000${source}`
}

export function getCachedSettingsForSource(
  source: SettingSource,
  root: string,
): SettingsJson | null | undefined {
  const key = perSourceKey(source, root)
  // undefined = cache miss; null = cached "no settings for this source"
  return perSourceCache.has(key) ? perSourceCache.get(key) : undefined
}

export function setCachedSettingsForSource(
  source: SettingSource,
  root: string,
  value: SettingsJson | null,
): void {
  perSourceCache.set(perSourceKey(source, root), value)
}

/**
 * Path-keyed cache for parseSettingsFile. Both getSettingsForSource and
 * loadSettingsFromDisk call parseSettingsFile on the same paths during
 * startup — this dedupes the disk read + zod parse.
 */
type ParsedSettings = {
  settings: SettingsJson | null
  errors: ValidationError[]
}
const parseFileCache = new Map<string, ParsedSettings>()

export function getCachedParsedFile(path: string): ParsedSettings | undefined {
  return parseFileCache.get(path)
}

export function setCachedParsedFile(path: string, value: ParsedSettings): void {
  parseFileCache.set(path, value)
}

export function resetSettingsCache(): void {
  sessionSettingsCache.clear()
  perSourceCache.clear()
  parseFileCache.clear()
}

/**
 * Plugin settings base layer for the settings cascade.
 * pluginLoader writes here after loading plugins;
 * loadSettingsFromDisk reads it as the lowest-priority base.
 */
let pluginSettingsBase: Record<string, unknown> | undefined

export function getPluginSettingsBase(): Record<string, unknown> | undefined {
  return pluginSettingsBase
}

export function setPluginSettingsBase(
  settings: Record<string, unknown> | undefined,
): void {
  pluginSettingsBase = settings
}

export function clearPluginSettingsBase(): void {
  pluginSettingsBase = undefined
}
