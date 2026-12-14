import { feature } from 'bun:bundle'
import { z } from 'zod/v4'
import { logEvent } from '../../services/analytics/index.js'
import type { ValidationResult } from '../../Tool.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { plural } from '../../utils/stringUtils.js'
import {
  resolveAttachments,
  validateAttachmentPaths,
} from '../BriefTool/attachments.js'
import {
  DESCRIPTION,
  SEND_USER_FILE_TOOL_NAME,
  SEND_USER_FILE_TOOL_PROMPT,
} from './prompt.js'
import { renderToolResultMessage, renderToolUseMessage } from './UI.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    files: z
      .array(z.string())
      .min(1)
      .describe(
        'File paths (absolute or relative to cwd) to send to the user.',
      ),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
export type Input = z.infer<InputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    attachments: z
      .array(
        z.object({
          path: z.string(),
          size: z.number(),
          isImage: z.boolean(),
          file_uuid: z.string().optional(),
        }),
      )
      .describe('Resolved attachment metadata'),
    sentAt: z
      .string()
      .optional()
      .describe(
        'ISO timestamp captured at tool execution; optional for resumed sessions.',
      ),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

export const SendUserFileTool = buildTool({
  name: SEND_USER_FILE_TOOL_NAME,
  searchHint: 'send files to the user as attachments',
  maxResultSizeChars: 100_000,
  userFacingName() {
    return 'SendUserFile'
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  isEnabled() {
    return feature('KAIROS') || feature('KAIROS_BRIEF') ? true : false
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return true
  },
  toAutoClassifierInput(input) {
    return input.files.join('\n')
  },
  async validateInput({ files }, _context): Promise<ValidationResult> {
    if (files.length === 0) {
      return {
        result: false,
        message: 'At least one file path is required.',
        errorCode: 1,
      }
    }
    return validateAttachmentPaths(files)
  },
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return SEND_USER_FILE_TOOL_PROMPT
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    const n = output.attachments.length
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: `Delivered ${n} ${plural(n, 'file')} to the user.`,
    }
  },
  renderToolUseMessage,
  renderToolResultMessage,
  async call({ files }, context) {
    const sentAt = new Date().toISOString()
    logEvent('tengu_send_user_file', { file_count: files.length })
    const appState = context.getAppState()
    const resolved = await resolveAttachments(files, {
      replBridgeEnabled: appState.replBridgeEnabled,
      signal: context.abortController.signal,
    })
    return { data: { attachments: resolved, sentAt } }
  },
} satisfies ToolDef<InputSchema, Output>)
