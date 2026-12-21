/**
 * gatewayBtwHandle.ts —— web /btw 侧问的 REPL 侧句柄（2026-12-15）。
 *
 * 网关 POST /gateway/btw 按会话精确路由 {type:'btw-request', requestId, question} 给在线 CLI 进程，
 * gatewayClient（React 树外）收到后经本模块 invoke 到 REPL 注册的 handler。handler 在 REPL 内
 * 用当前上下文构造 CacheSafeParams 并调 runSideQuestion —— 与 CLI /btw 同源：不进主对话、
 * 不打断主循环。回答经 btw-result 回执网关的等待方。
 * 仿 gatewayInterruptHandle.ts 的「模块级全局 + set/get」模式，供 React 树外代码调用。
 */

export type BtwReply = { ok: boolean; response?: string; error?: string }

let handler: ((question: string) => Promise<BtwReply>) | null = null

export function setGatewayBtwHandle(
  h: ((question: string) => Promise<BtwReply>) | null,
): void {
  handler = h
}

/** gatewayClient 收到网关 btw-request 时调用；未挂载（headless 无 REPL）时明确报错。 */
export async function invokeGatewayBtw(question: string): Promise<BtwReply> {
  if (!handler) return { ok: false, error: '当前会话未挂载 /btw 处理器' }
  try {
    return await handler(question)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
