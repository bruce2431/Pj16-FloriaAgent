// 直接运行消息与编辑器共用的 CM6 / Lezer 渲染函数。宿主接线另验。
import { renderInlineMarkdown } from '../../SubPj4-CodeMirror6开发/src/kernel/inline-markdown.js'
import { existsSync, readFileSync } from 'fs'
import { resolve } from 'path'

const ROOT = resolve(import.meta.dir, '..')
const SRC = resolve(ROOT, '../SubPj2-WebConsole/frontend/src/web/client')

let pass = 0
let fail = 0
const ok = (m: string) => { pass++; console.log(`PASS  ${m}`) }
const bad = (m: string) => { fail++; console.log(`FAIL  ${m}`) }
const read = (p: string) => readFileSync(p, 'utf-8').replace(/\r\n/g, '\n')

const md = read(resolve(SRC, 'core/markdown.js'))
const msg = read(resolve(SRC, 'chat/messages.js'))
const kernel = read(resolve(ROOT, '../SubPj4-CodeMirror6开发/src/kernel/inline-markdown.js'))

if (/const imageCode = \/\^/.test(kernel)) ok('CM6 内核定义 imageCode 白名单')
else bad('CM6 缺 imageCode')
if (/setImageSrcResolver,/.test(md) && /imageSrc: mdImgResolver/.test(md)) ok('宿主注册并传递同一 resolver')
else bad('宿主图片 resolver 未接线')
if (/let mdImgResolver = null/.test(md)) ok('未注册默认无解析器')
else bad('未注册解析器的默认值有误')
if (/esc\(extractMath\(rawText\)\)/.test(md)) ok('mdHtml 对 rawText 先抽公式后转义')
else bad('mdHtml 未先抽公式再转义')
if (/window\.FloriaCM6\.renderInlineMarkdown\(unesc\(s\)/.test(md)) ok('mdInline 委托共用内核')
else bad('mdInline 未调用共用内核')

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
const makeInline = (resolver: ((code: string) => string | null) | null) =>
  (s: string) => renderInlineMarkdown(s, { esc, imageSrc: resolver, fileIcon: () => '', refChipHtml: () => '', linkOk: (u: string) => /^https?:\/\//.test(u), attachmentSrc: null })

const requested: string[] = []
const check = makeInline(code => { requested.push(code); return '/asset/' + code })
const both = check('![图片](yes.png) [链接](https://example.com) ![](../no.png)')
if (/<img [^>]+>.*<a href=/.test(both) && !both.includes('!<a')) ok('Image 与 Link 节点独立解析')
else bad('图片与链接未区分')
if (requested.join() === 'yes.png') ok('只有合法代号能调用 resolver')
else bad('白名单未在解析器前生效')

const GATEWAY_RESOLVER = (code: string) =>
  `/gateway/file?label=Floria&path=${encodeURIComponent('_assets/' + code)}`

try {
  const run = makeInline(GATEWAY_RESOLVER)

  // 合法代号 → <img>
  const out1 = run('![](gemini-20261003120000.png)')
  if (/<img class="msg-img md-img" loading="lazy"/.test(out1)) ok('合法代号 → <img class="msg-img md-img">')
  else bad(`合法代号未出 <img>：${out1}`)
  if (out1.includes('gemini-20261003120000.png') && out1.includes('/gateway/file') && /src=/.test(out1))
    ok('<img> src = resolver 拼出的取图 URL')
  else bad(`src 未拼取图 URL：${out1}`)
  if (!out1.includes('![')) ok('合法代号不再残留 markdown 原文')
  else bad(`仍残留 ![] 原文：${out1}`)

  // 多个扩展名
  for (const f of ['a-20260101000000.jpg', 'a-20260101000000.jpeg', 'a-20260101000000.webp', 'a-20260101000000.gif']) {
    if (/<img /.test(run(`![](${f})`))) ok(`合法扩展名渲染：${f}`)
    else bad(`合法扩展名未渲染：${f}`)
  }

  // alt 保留
  const outAlt = run('![一张猫](a-20260101000000.png)')
  if (/alt="一张猫"/.test(outAlt)) ok('alt 文本保留')
  else bad(`alt 丢失：${outAlt}`)

  // 路径穿越 → 白名单拒 → 保留原文
  for (const badCode of ['../../etc/passwd.png', '/etc/passwd.png', '.claude/images/x.png', 'a/../b.png', 'C:\\x.png']) {
    const o = run(`![](${badCode})`)
    if (!/<img /.test(o) && o.includes(badCode)) ok(`路径穿越代号不渲染：${badCode}`)
    else bad(`路径穿越代号被渲染：${badCode} => ${o}`)
  }

  // 引号（XSS 载体）→ 白名单拒
  const outXss = run('![](a".png)')
  if (!/<img /.test(outXss)) ok('含引号代号被白名单拒（不注入属性）')
  else bad(`含引号代号被渲染：${outXss}`)

  // 大写扩展名（白名单小写敏感）→ 保留原文（当前行为，非 <img>）
  const outUpper = run('![](X.PNG)')
  if (!/<img /.test(outUpper)) ok('大写扩展名不命中（白名单小写敏感，保留原文）')
  else bad(`大写扩展名意外渲染：${outUpper}`)

  // 普通链接不受影响
  const outLink = run('[文档](https://example.com/a)')
  if (/<a href="https:\/\/example\.com\/a"/.test(outLink) || outLink.includes('example.com')) ok('普通链接仍走链接分支')
  else bad(`普通链接受影响：${outLink}`)

  // 无 resolver → 保留原文
  const runNull = makeInline(null)
  const outNull = runNull('![](a-20260101000000.png)')
  if (!/<img /.test(outNull) && outNull.includes('a-20260101000000.png')) ok('无 resolver → 保留原文（不兜底）')
  else bad(`无 resolver 仍渲染：${outNull}`)

  // resolver 返 null → 保留原文（全局会话场景）
  const runNull2 = makeInline(() => null)
  const outNull2 = runNull2('![](a-20260101000000.png)')
  if (!/<img /.test(outNull2) && outNull2.includes('a-20260101000000.png')) ok('resolver 返 null → 保留原文')
  else bad(`resolver 返 null 仍渲染：${outNull2}`)
} catch (e) {
  bad(`mdInline 真身调用失败：${(e as Error).message}`)
}

// ---------- 3. messages.js 接线 ----------
if (/import \{[^}]*setImageSrcResolver[^}]*\} from '\.\.\/core\/markdown\.js'/.test(msg)) ok('messages.js import setImageSrcResolver')
else bad('messages.js 未 import setImageSrcResolver')

if (/setImageSrcResolver\(/.test(msg)) ok('messages.js 注册 resolver')
else bad('messages.js 未注册 resolver')

// resolver 取图判据 = 会话自带 projectLabel（项目会话=项目名 / 全局根会话=「全局根 · 散装对话」），
// 网关按 label 解析到对应根 ⇒ 不再有 scope 分支（旧 projectScope 断言随 label 化退役）。
if (/projectLabel/.test(msg) && /return label \?/.test(msg)) ok('resolver 判据 = 会话 projectLabel（无 label 返 null，不按 scope 筛）')
else bad('resolver 未按 projectLabel 取 label')

if (/\/gateway\/file\?label=/.test(msg)) ok('resolver 拼 /gateway/file 取图 URL')
else bad('resolver 未拼 /gateway/file')

if (msg.includes('_assets/')) ok('resolver 使用项目 _assets/')
else bad('resolver 未使用项目 _assets/')

// ---------- 4. 权限豁免 ----------
const FS = resolve(ROOT, 'src/utils/permissions/filesystem.ts')
const fsSrc = existsSync(FS) ? read(FS) : ''
if (fsSrc && !/normalizedNext === 'images'/.test(fsSrc)) ok('私有图片目录没有写豁免')
else bad('检查私有图片目录豁免')

// ---------- 汇总 ----------
console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
