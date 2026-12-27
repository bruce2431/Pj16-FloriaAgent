import { expect, test } from 'bun:test'
import { foldRepeatedLines } from '../src/tools/BashTool/repeatedLines.js'
import { singleEditedLine } from '../src/tools/FileEditTool/editedLine.js'
import { structuredPatch } from 'diff'
import { formatNumberedMatches } from '../src/tools/GrepTool/numberedMatches.js'

function patch(before: string, after: string) {
  return structuredPatch('f', 'f', before, after, '', '', { context: 3 })!.hunks
}

test('edit location follows the actual replacement, excluding patch context', () => {
  const prefix = 'context\n'.repeat(260)
  expect(singleEditedLine(patch(prefix + 'old\n', prefix + 'new\n'))).toBe(261)
  expect(singleEditedLine(patch('old', 'new'))).toBe(1)
  expect(singleEditedLine(patch('首\r\n旧\r\n尾', '首\r\n新\r\n尾'))).toBe(2)
})

test('do not report an edit line for ambiguous edits, insertions or deletions', () => {
  for (const [a, b] of [
    ['a\nb\n', 'b\na\n'],
    ['a\nb\n', 'c\nd\n'],
    ['a\n', 'a\nb\n'],
    ['a\nb\n', 'b\n'],
    ['abc', 'abc'],
    ['old\n' + 'x\n'.repeat(10) + 'end', 'new\n' + 'x\n'.repeat(10) + 'tail'],
  ] as const) expect(singleEditedLine(patch(a, b))).toBeUndefined()
})

test('long runs preserve total count, diagnostics, order and the final newline', () => {
  const repeated = '正在等待构建产物 (no change)\n'
  const raw = repeated.repeat(22) + 'WARN at 42\n' + repeated.repeat(7) + 'done\n'
  const result = foldRepeatedLines(raw)
  expect(result.length).toBeLessThan(raw.length)
  expect(result).toBe(
    repeated + '[identical consecutive lines: 22 total, including above]\n' +
    'WARN at 42\n' + repeated + '[identical consecutive lines: 7 total, including above]\ndone\n',
  )
})

test('short runs, unique lines and blank lines are not collapsed', () => {
  const data = 'x'.repeat(100)
  const raw = [data, data, data, data + ' ', 'x\n'.repeat(8), '\n'.repeat(500), data].join('\n')
  expect(foldRepeatedLines(raw)).toBe(raw)
})

test('grep groups only adjacent results from the same Windows path', () => {
  const path = 'C:\\repo\\模块-12-a.ts'
  const rows = [path + '\0' + '8-before', path + '\0' + '9:match:4:', '--',
    path + '\0' + '12:match', 'C:\\repo\\b.ts\0' + '7:tail']
  expect(formatNumberedMatches(rows, p => p.slice(8))).toBe(
    '模块-12-a.ts:\n8-before\n9:match:4:\n--\n模块-12-a.ts:12:match\nb.ts:7:tail',
  )
})

test('grep keeps unprefixed lines, pages starting with context and filenames with colons', () => {
  const lines = ['7:match', '/a:b.ts\0' + '22-context', '--', '12:tail']
  expect(formatNumberedMatches(lines, p => p)).toBe('7:match\n/a:b.ts-22-context\n--\n12:tail')
})
