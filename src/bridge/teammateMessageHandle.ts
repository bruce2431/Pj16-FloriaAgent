/**
 * teammateMessageHandle.ts —— 组员插话的 REPL 侧句柄（2026-12-04）。
 *
 * web 侧栏卡片（SubagentCard）输入栏 → POST /gateway/subagent/message → 网关转发
 * {type:'subagent-message-request'} 到本会话 CLI → gatewayClient 经本模块 invoke 到 REPL
 * 注册的 sender，按 agentId 找到活任务后注入 pendingUserMessages（带 injected 标记，
 * 转录投影折进「已处理」）。
 *
 * 与 teammateTranscriptHandle 同模式：模块级全局 + set/invoke，未挂载（headless 无 REPL）
 * 明确报错，不静默。
 */

export type TeammateMessageResult = { ok: boolean; error?: string }

let sender: ((agentId: string, text: string) => TeammateMessageResult) | null = null

export function setTeammateMessageSender(
  fn: ((agentId: string, text: string) => TeammateMessageResult) | null,
): void {
  sender = fn
}

export function sendTeammateMessage(agentId: string, text: string): TeammateMessageResult {
  if (!sender) return { ok: false, error: '会话界面未挂载，无法插话' }
  try {
    return sender(agentId, text)
  } catch (e) {
    return { ok: false, error: String((e as { message?: unknown })?.message || e) }
  }
}
