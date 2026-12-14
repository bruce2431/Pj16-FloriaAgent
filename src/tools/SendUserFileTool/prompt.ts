export const SEND_USER_FILE_TOOL_NAME = 'send_user_file'

export const DESCRIPTION = 'Send files to the user'

export const SEND_USER_FILE_TOOL_PROMPT = `Send one or more files to the user as attachments.

\`files\` takes file paths (absolute or relative to the current working directory). Use it for deliverables the user should receive directly — images, screenshots, reports, diffs, logs, or generated artifacts.

Files are delivered alongside your message. Explain what each file is through \`SendUserMessage\` (or your reply) instead of relying on paths alone.`
