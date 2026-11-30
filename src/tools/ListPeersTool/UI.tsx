import React from 'react'
import { MessageResponse } from '../../components/MessageResponse.js'
import { Text } from '../../ink.js'
import { jsonParse } from '../../utils/slowOperations.js'
import type { Input, ListPeersOutput } from './ListPeersTool.js'

/** 工具行：只显示关键词（候选/命中明细在结果消息里）。 */
export function renderToolUseMessage(input: Partial<Input>): React.ReactNode {
  return typeof input.query === 'string' && input.query
    ? `🔎 会话发现 ${input.query}`
    : '🔎 会话发现'
}

export function renderToolResultMessage(
  content: ListPeersOutput | string,
  _progressMessages: unknown,
  { verbose: _verbose }: { verbose: boolean },
): React.ReactNode {
  const result: ListPeersOutput =
    typeof content === 'string' ? jsonParse(content) : content
  return (
    <MessageResponse>
      <Text dimColor>{result.message}</Text>
    </MessageResponse>
  )
}
