import { isCompactLinePrefixEnabled } from '../../utils/file.js'
import { FILE_READ_TOOL_NAME } from '../FileReadTool/prompt.js'

function getPreReadInstruction(): string {
  return `\n- First use ${FILE_READ_TOOL_NAME} on this exact file. A read of the target section suffices. Grep and shell output do not count. Reuse a current read.`
}

export function getEditToolDescription(): string {
  return getDefaultEditDescription()
}

function getDefaultEditDescription(): string {
  const prefixFormat = isCompactLinePrefixEnabled()
    ? 'line number + tab'
    : 'spaces + line number + arrow'
  const minimalUniquenessHint =
    process.env.USER_TYPE === 'ant'
      ? `\n- Use the smallest old_string that's clearly unique — usually 2-4 adjacent lines is sufficient. Avoid including 10+ lines of context when less uniquely identifies the target.`
      : ''
  return `Performs exact string replacements in files.

Usage:${getPreReadInstruction()}
- Exclude the Read prefix (${prefixFormat}) from old_string and new_string. Preserve exact indentation (tabs/spaces) after it.
- ALWAYS prefer editing existing files in the codebase. NEVER write new files unless explicitly required.
- Only use emojis if the user explicitly requests it. Avoid adding emojis to files unless asked.
- \`old_string\` must be unique or the edit fails. Add context to disambiguate, or use \`replace_all\` to change every occurrence (e.g. a file-wide rename).${minimalUniquenessHint}
- For simple fixes briefly report the change, verification and requested details. Cite only verified line numbers.`
}
