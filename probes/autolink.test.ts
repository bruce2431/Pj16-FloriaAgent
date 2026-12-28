import { expect, test } from 'bun:test'
import { scanAutolinks } from '../../SubPj4-CodeMirror6开发/src/kernel/autolink.js'

// 与消息流 core/markdown.js mdInline 同一文法：两端边界用例一致（消息侧由 build:dev + 浏览器实测覆盖，
// 客户端模块依赖拼接产物，故此处只测 CM6 包的纯扫描函数）。
const U = 'https://www.google.co.jp/maps/@35.6908541,139.7128145,14z?entry=ttu&g_ep=EgoyMDI2MTIxNi4wIKXMDSoASAFQAw%3D%3D'

test('bare URL starts right after Chinese text or fullwidth punctuation', () => {
  for (const s of [`长连接比如${U}`, `链接：${U}`, `看 ${U}`, `(${U})`]) {
    const [hit] = scanAutolinks(s)
    expect(hit?.url).toBe(U)
  }
  expect(scanAutolinks(`x${U}`)).toEqual([])
})

test('bare URL stops at CJK and fullwidth punctuation, trims ASCII trailing punctuation', () => {
  const [hit] = scanAutolinks(`${U}，意思是明早还会重置吗`)
  expect(hit?.url).toBe(U)
  expect(hit?.to).toBe(U.length)
  expect(scanAutolinks(`见 https://a.com/x. 和 https://b.com/y!`).map((h) => h.url)).toEqual([
    'https://a.com/x',
    'https://b.com/y',
  ])
})

test('URLs inside HTML tags are skipped; markdown angle autolinks still link', () => {
  expect(scanAutolinks('<a href="https://a.com/x">text</a>')).toEqual([])
  expect(scanAutolinks('<img src="https://a.com/i.png">')).toEqual([])
  expect(scanAutolinks('见 <https://a.com/x> 和 https://b.com/y').map((h) => h.url)).toEqual([
    'https://a.com/x',
    'https://b.com/y',
  ])
})
