import { isEnvDefinedFalsy, isEnvTruthy } from './envUtils.js'

/**
 * 延迟工具公告路径开关。
 *
 * true → 经落盘的 `deferred_tools_delta` 附件按差量公告（尾部增量，池变化不废前缀）。
 * false → services/api/claude.ts 每次请求临时前置 `<available-deferred-tools>`，
 *        池一变（如回合内 @ 热启用）就废掉整段缓存前缀。
 *
 * 本 fork 默认开启；`CLAUDE_CODE_DEFERRED_TOOLS_DELTA` 显式 true/false 可覆盖。
 * utils/toolSearch.ts 与 ToolSearchTool/prompt.ts 共用此判据，避免两处漂移。
 */
export function isDeferredToolsDeltaEnabled(): boolean {
  if (isEnvTruthy(process.env.CLAUDE_CODE_DEFERRED_TOOLS_DELTA)) return true
  if (isEnvDefinedFalsy(process.env.CLAUDE_CODE_DEFERRED_TOOLS_DELTA)) {
    return false
  }
  return true
}
