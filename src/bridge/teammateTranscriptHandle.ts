/**
 * teammateTranscriptHandle.ts —— 组员转录的 REPL 侧句柄（2026-11-30）。
 *
 * web 摘要浮层点开某条组员 → 网关转发 {type:'subagent-transcript-request'} 到本会话 CLI →
 * gatewayClient（React 树外）经本模块 invoke 到 REPL 注册的 reader。组员消息的权威源是
 * AppState.tasks 的 in_process_teammate.messages 镜像（不在 subagents/** 落盘），
 * 只有 REPL 侧拿得到，故用「模块级全局 + set/invoke」模式（同 gatewayQueueNudgeHandle）。
 */

export type TeammateTranscript = {
  agentId: string
  agentType: string
  description: string
  messages: unknown[]
  truncated: boolean
}

let reader: ((agentId: string) => TeammateTranscript | null) | null = null
let dirsProvider: (() => string[]) | null = null

export function setTeammateTranscriptReader(
  fn: ((agentId: string) => TeammateTranscript | null) | null,
): void {
  reader = fn
}

/**
 * 跨 cwd 组员转录目录供给：gatewayClient 读不到活任务镜像（任务表回收后）时，
 * 需按名册成员 cwd 扫描其目标项目的 subagents 目录。目录计算依赖 AppState 名册，
 * 由 REPL 注册。
 */
export function setTeammateProjectDirsProvider(
  fn: (() => string[]) | null,
): void {
  dirsProvider = fn
}

export function getTeammateProjectDirs(): string[] {
  try {
    return dirsProvider?.() ?? []
  } catch {
    return []
  }
}

/** gatewayClient 收到组员转录请求时调用；未挂载（headless 无 REPL）返回 null 交调用方回落。 */
export function readTeammateTranscript(agentId: string): TeammateTranscript | null {
  if (!reader) return null
  try {
    return reader(agentId)
  } catch {
    return null
  }
}
