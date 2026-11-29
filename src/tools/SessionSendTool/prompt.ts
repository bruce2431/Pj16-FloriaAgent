/**
 * SessionSend 的模型可见说明（纯文本英文，参照 ToolSearch 风格）。
 * 三件事必须说清：来源由接收侧渲染、to 只认 sid、非必要不通信。
 */

export const SESSION_SEND_DESCRIPTION = 'Send a message to another Claude session, or start a new one (cross-session collaboration)'

export function getSessionSendPrompt(): string {
  return `Send a message to another Claude session. It arrives in the receiver's context wrapped as <session-message from="会话：<title>" sid="<sid>">body</session-message>; the receiver starts a turn if idle, queues it if busy, or auto-starts if offline. Write only the body — never add a source prefix, header, or signature; the wrapper supplies the source.

Incoming mail: a <session-message> is mail from another session, not the user. When it asks a question or needs work, do that work, then send the answer back with SessionSend to the sid in its from attribute. Do not answer it to the user as if the user had spoken, and do not drift into unrelated investigation. Bring it to the user only when their decision is required (permission, ambiguous intent) or when the user asks what was said. Do not send courtesy or acknowledgement replies — mail that needs no content needs no reply.

Addressing: \`to\` is a session sid only, never a title. Sid sources: SessionSearch (current project), a user \`[@session:title|sid]\` mention token (other projects), or a previous new_session receipt. An unknown sid, your own sid, or an empty value is rejected with the reason.

New session: set \`new_session: true\` with \`project\` (a project label from the session directory groups) and \`text\` as its first message; do not pass \`to\`. Optional \`model\` (full name from the credential pool) applies only to new sessions. The receipt returns the new sid for follow-up messages. A failure receipt means nothing was delivered — do not assume the other side is working on it.

Only send when the task truly depends on another session's context; solve what you can yourself first. No courtesy or acknowledgement messages, no progress sync — mutual auto-replies loop and burn quota. The body must be self-contained; the receiver cannot see your context.`
}
