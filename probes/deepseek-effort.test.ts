import { expect, test } from 'bun:test'
import { isSimpleDeepSeekTurn as simple, withDeepSeekLookupHints as hints } from '../src/utils/deepseekEffort'
const ask = (content: unknown) => ({ type: 'user', message: { content } } as any)
const tool = (name: string) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', name, id: 'read1' }] },
} as any)
const result = (content: unknown, is_error = false) =>
  ask([{ type: 'tool_result', tool_use_id: 'read1', content, is_error }])

test('lookup hints are tool-specific, replay stable and leave transcripts untouched', () => {
  const tools = [{ name: 'Read' }, { name: 'Grep' }]
  for (const text of ['读取 app.ts 第 81 行', 'Print line 81 of app.ts']) {
    const first = ask(text)
    const wire = hints([first], tools)
    expect(JSON.stringify(wire)).toContain('offset=81, limit=1')
    expect(hints([first, tool('Read'), result('line'), ask('继续')], tools)[0]).toEqual(wire[0])
    expect(first.message.content).toBe(text)
    expect(hints([first], [{ name: 'Grep' }])[0]).toBe(first)
  }
  for (const text of ['只返回 app.ini 中 region 的值', 'get the value of region in app.ini']) {
    const first = ask([{ type: 'text', text }])
    expect(JSON.stringify(hints([first], tools))).toContain('output_mode=')
    expect(hints([first], [{ name: 'Read' }])[0]).toBe(first)
  }
  const other = [ask('只回复OK'), ask('read line 8 of a.ts and explain'), result('Print line 8 of a.ts'),
    { ...ask('Print line 8 of a.ts'), isMeta: true }, ask([{ type: 'text', text: 'Print line 8 of a.ts' }, { type: 'image' }])]
  expect(hints(other, tools)).toEqual(other)
})

test('recognize only whole, mechanical requests', () => {
  for (const text of ['读取 east.cfg 第 161 行，只返回原文。', '只返回 app.ini 中 region 的值',
    'Print line 8 of src/app.ts', 'Reply with only OK', '只回复：ALPHA-37']) {
    expect(simple([ask(text)])).toBe(true)
  }
  for (const text of ['继续', '分析错误', '读取 east.cfg 第 161 行，再修复',
    'read line 8 of a.ts and explain', 'return only OK if tests pass',
    'get vulnerabilities in code.rs', '只返回 app.ini 中 region 的值，并校验']) {
    expect(simple([ask(text)])).toBe(false)
  }
})
test('raise effort on tool errors, unexpected work, or mixed requests', () => {
  const prompt = ask('Print line 8 of app.ts')
  const first = [prompt, tool('Read')]
  expect(simple([...first, result('answer')])).toBe(true)
  expect(simple([prompt, tool('Glob'), result('app.ts'), tool('Read'), result('line')])).toBe(true)
  expect(simple([prompt, tool('Glob'), result('app.ts'), tool('Glob'), result('app.ts')])).toBe(false)
  const prior = { type: 'assistant', message: { usage: { input_tokens: 200000, output_tokens: 10 } } } as any
  expect(simple([prior, prompt])).toBe(false)
  expect(simple([ask('return only JSON')])).toBe(false)
  expect(simple([...first, result('error', true)])).toBe(false)
  expect(simple([...first, result('x'.repeat(8193))])).toBe(false)
  expect(simple([...first, result('answer'), tool('Read'), result('answer')])).toBe(false)
  expect(simple([prompt, tool('Bash'), result('ok')])).toBe(false)
  expect(simple([prompt, ask('继续分析')])).toBe(false)
  expect(simple([prompt, { type: 'attachment', attachment: { type: 'queued_command' } } as any])).toBe(false)
  expect(simple([ask([{ type: 'text', text: '只回复OK' }, { type: 'image' }])])).toBe(false)
})
