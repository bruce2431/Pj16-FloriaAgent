/**
 * CLI `!命令` 结果上报网关终端缓冲：web 侧栏终端标签页轮询 /gateway/terminal 展示，不进消息流。
 */
import { getSessionId } from '../bootstrap/state.js'
import { getGatewayToken } from '../utils/gatewayToken.js'
import { pwd } from '../utils/cwd.js'

function reportUrl(): string {
  const base = (process.env.FLOIRA_GATEWAY || 'http://127.0.0.1:8124').replace(/\/+$/, '')
  const tok = getGatewayToken()
  return `${base}/gateway/terminal/report${tok ? `?token=${encodeURIComponent(tok)}` : ''}`
}

export async function reportCliBashStart(command: string): Promise<string | null> {
  try {
    const res = await fetch(reportUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: getSessionId(), phase: 'start', command, cwd: pwd() }),
      signal: AbortSignal.timeout(2000),
    })
    if (!res.ok) return null
    const j = (await res.json()) as { requestId?: string }
    return typeof j.requestId === 'string' ? j.requestId : null
  } catch {
    return null
  }
}

export function reportCliBashEnd(input: {
  requestId: string | null
  command: string
  stdout: string
  stderr: string
  interrupted?: boolean
  exitCode?: number | null
}): void {
  try {
    void fetch(reportUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: getSessionId(), phase: 'end', ...input, cwd: pwd() }),
      signal: AbortSignal.timeout(2000),
    }).catch(() => {})
  } catch {
    /* 网关未起忽略 */
  }
}
