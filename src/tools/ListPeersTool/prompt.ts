/**
 * ListPeers 的模型可见说明：会话发现唯一入口（取代 SessionSearch）。
 * 传输按平台择一：Windows 网关在线查网关目录、不在则扫同根转录 + 会话注册；
 * Linux/mac 走 UDS 注册表。发送统一用 SendMessage（sid 为 to）。
 */

export const LIST_PEERS_DESCRIPTION =
  'List peer Floria sessions and their sids for SendMessage (discovery entry for cross-session messaging)'

export function getListPeersPrompt(): string {
  return `List peer sessions and return their sids for \`SendMessage\`.

Discovery follows the available transport: with the local gateway connected it reads the gateway session directory; otherwise it scans this root's transcripts (\`.claude/projects\`) plus the live session registry (\`.claude/runtime/sessions\`). On Linux/macOS the registry's messaging socket path is the peer address.

\`query\` is an optional title keyword (case-insensitive substring), not a sentence. Up to 10 most recently updated peers are returned, excluding this session. The receipt lists sid, title, update time and state; send with \`SendMessage({"to": "<sid>", "message": "..."})\`. Cross-session messages are plain text only. Read-only; it performs no external action.`
}
