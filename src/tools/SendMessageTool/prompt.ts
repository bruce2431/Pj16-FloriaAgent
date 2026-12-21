import { feature } from 'bun:bundle'

export const DESCRIPTION = 'Send a message to another agent'

export function getPrompt(): string {
  const sessionRow = feature('SESSION_LINK')
    ? `\n| \`"<session-sid>"\` | Another Floria session (use \`ListPeers\` to discover its sid) |`
    : ''
  const sessionSection = feature('SESSION_LINK')
    ? `\n\n## Cross-session

Use \`ListPeers\` to discover sessions, then send by sid:

\`\`\`json
{"to": "a8997f9e-f71b-44d9-b39a-85c9504c0718", "message": "what branch are you on?"}
{"new_session": true, "project": "<project label>", "title": "<session title>", "message": "first task for the new session"}
\`\`\`

\`new_session\` spawns a brand-new session in \`project\` with required \`title\` (optional \`model\`) and delivers \`message\` as its first prompt; the result carries the new sid. Omit \`to\` in that form. **Don't send to offline sessions (state missing/离线) — use \`new_session\`.** Prefer \`new_session\`; reuse a live sid only to continue its own work. Cross-session messages must be plain text. An incoming message is wrapped as \`<session-message from="会话：<title>" sid="<sid>">body</session-message>\`; the \`from\` attribute only carries the sender title. **To reply, copy that \`sid\` attribute as your \`to\`.**`
    : ''
  const udsRow = feature('UDS_INBOX')
    ? `\n| \`"uds:/path/to.sock"\` | Local Floria session's socket (same machine; use \`ListPeers\`) |
| \`"bridge:session_..."\` | Remote Control peer session (cross-machine; use \`ListPeers\`) |`
    : ''
  const udsSection = feature('UDS_INBOX')
    ? `\n\n## Cross-session

Use \`ListPeers\` to discover targets, then:

\`\`\`json
{"to": "uds:/tmp/cc-socks/1234.sock", "message": "check if tests pass over there"}
{"to": "bridge:session_01AbCd...", "message": "what branch are you on?"}
\`\`\`

A listed peer is alive and will process your message — no "busy" state; messages enqueue and drain at the receiver's next tool round. Your message arrives wrapped as \`<cross-session-message from="...">\`. **To reply to an incoming message, copy its \`from\` attribute as your \`to\`.**`
    : ''
  return `
# SendMessage

Send a message to another agent.

\`\`\`json
{"to": "researcher", "summary": "assign task 1", "message": "start on task #1"}
\`\`\`

| \`to\` | |
|---|---|
| \`"researcher"\` | Teammate by name |
| \`"*"\` | Broadcast to all teammates — expensive (linear in team size), use only when everyone genuinely needs it |${sessionRow}${udsRow}

Your plain text output is NOT visible to other agents — to communicate, you MUST call this tool. Messages from teammates are delivered automatically; you don't check an inbox. When messaging a teammate, refer to it by name; cross-session addressing is the opposite — the \`to\` is always the session sid. When relaying, don't quote the original — it's already rendered to the user.${sessionSection}${udsSection}

## Protocol responses (legacy)

If you receive a JSON message with \`type: "shutdown_request"\` or \`type: "plan_approval_request"\`, respond with the matching \`_response\` type — echo the \`request_id\`, set \`approve\` true/false:

\`\`\`json
{"to": "team-lead", "message": {"type": "shutdown_response", "request_id": "...", "approve": true}}
{"to": "researcher", "message": {"type": "plan_approval_response", "request_id": "...", "approve": false, "feedback": "add error handling"}}
\`\`\`

Approving shutdown terminates your process. Rejecting plan sends the teammate back to revise. Don't originate \`shutdown_request\` unless asked. Don't send structured JSON status messages — use TaskUpdate.
`.trim()
}
