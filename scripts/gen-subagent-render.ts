// 子代理转录镜像生成：把 core/mention-syntax.js 的引用解析/chip 核心段同步进
// public/browser/Config/SubagentCard/subagent-render.js（静态卡跨包无法 import，只能落生成物）。
// 源侧以 `// @mirror:ref-begin <名>` … `// @mirror:ref-end <名>` 圈定多个区段，按文件顺序拼接；
// 目标侧只有一个同名标记对，整块替换。每次构建自动重跑，杜绝手抄漂移。
import { readFileSync, writeFileSync } from 'node:fs'

const SRC = 'src/web/client/core/mention-syntax.js'
const DST = 'src/web/public/browser/Config/SubagentCard/subagent-render.js'

const src = readFileSync(SRC, 'utf8')
const blocks: string[] = []
const re = /\/\/ @mirror:ref-begin[^\n]*\n([\s\S]*?)\/\/ @mirror:ref-end[^\n]*/g
let m: RegExpExecArray | null
while ((m = re.exec(src))) blocks.push(m[1].trimEnd())
if (!blocks.length) {
  console.error('[gen-subagent-render] 源文件缺少 @mirror 标记')
  process.exit(1)
}

const generated = blocks.join('\n')
const dst = readFileSync(DST, 'utf8')
const dstRe = /\/\/ @mirror:ref-begin[^\n]*\n[\s\S]*?\/\/ @mirror:ref-end[^\n]*/
if (!dstRe.test(dst)) {
  console.error('[gen-subagent-render] 镜像文件缺少 @mirror 标记')
  process.exit(1)
}
const next = dst.replace(
  dstRe,
  `// @mirror:ref-begin generated（由 scripts/gen-subagent-render.ts 从 core/mention-syntax.js 生成，勿手改）\n${generated}\n  // @mirror:ref-end generated`,
)
if (next !== dst) writeFileSync(DST, next)
console.log(`[gen-subagent-render] ${blocks.length} 段 → ${DST}`)
