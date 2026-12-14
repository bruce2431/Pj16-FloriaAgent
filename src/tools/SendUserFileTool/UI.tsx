import React from 'react'
import { AttachmentList } from '../BriefTool/UI.js'
import type { Input, Output } from './SendUserFileTool.js'

export function renderToolUseMessage(
  input: Partial<Input>,
): React.ReactNode {
  const files = input.files?.filter(Boolean) ?? []
  if (files.length === 0) {
    return null
  }
  return files.join(', ')
}

export function renderToolResultMessage(output: Output): React.ReactNode {
  return <AttachmentList attachments={output.attachments} />
}
