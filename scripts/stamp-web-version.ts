// 构建期按内容哈希升前端缓存版本：仅当 app.js / 侧栏浏览器 IIFE / styles.css 内容变化时，
// 同步 +1 index.html 的 /app.js?v=N 与 sw.js 的 CACHE/FORCE_RELOAD_ONCE，旧客户端自动整页重载一次。
// 哈希记录在 sw.js 注释行，不新增文件；必须在 gen-web-assets 之前跑。
const root = import.meta.dir + '/..'
const indexPath = `${root}/src/web/public/index.html`
const swPath = `${root}/src/web/public/sw.js`
const hashInputs = [
  `${root}/src/web/public/app.js`,
  `${root}/src/web/public/styles.css`,
  `${root}/src/web/public/browser/floria-side-browser.iife.js`,
  `${root}/src/web/public/browser/floria-glass-dialog.iife.js`,
  `${root}/src/web/public/browser/floria-glass-menus.iife.js`,
  `${root}/src/web/public/browser/floria-sidebar-browser.css`,
]

const hasher = new Bun.CryptoHasher('sha1')
for (const f of hashInputs) {
  if (await Bun.file(f).exists()) hasher.update(await Bun.file(f).arrayBuffer())
}
const hash = hasher.digest('hex').slice(0, 16)

const indexText = await Bun.file(indexPath).text()
const swText = await Bun.file(swPath).text()
const prevHash = (/\/\/ web-hash: ([0-9a-f]+)/.exec(swText) || [])[1] || ''
if (prevHash === hash) {
  console.log(`[stamp-web-version] 前端内容未变（${hash}），跳过升版`)
  process.exit(0)
}
const vIndex = Number((/\/app\.js\?v=(\d+)/.exec(indexText) || [])[1] || 0)
const vSw = Number((/floria-v(\d+)/.exec(swText) || [])[1] || 0)
const next = Math.max(vIndex, vSw) + 1

const nextIndex = indexText
  .replace(/\/app\.js\?v=\d+/, `/app.js?v=${next}`)
  .replace(/\/browser\/floria-side-browser\.iife\.js\?v=\d+/, `/browser/floria-side-browser.iife.js?v=${next}`)
  .replace(/\/browser\/floria-glass-dialog\.iife\.js\?v=\d+/, `/browser/floria-glass-dialog.iife.js?v=${next}`)
  .replace(/\/browser\/floria-glass-menus\.iife\.js\?v=\d+/, `/browser/floria-glass-menus.iife.js?v=${next}`)
  .replace(/\/browser\/floria-sidebar-browser\.css\?v=\d+/, `/browser/floria-sidebar-browser.css?v=${next}`)
let nextSw = swText
  .replace(/const CACHE = 'floria-v\d+'/, `const CACHE = 'floria-v${next}'`)
  .replace(/const FORCE_RELOAD_ONCE = 'floria-v\d+'/, `const FORCE_RELOAD_ONCE = 'floria-v${next}'`)
if (prevHash) nextSw = nextSw.replace(/\/\/ web-hash: [0-9a-f]+/, `// web-hash: ${hash}`)
else nextSw = `// web-hash: ${hash}\n${nextSw}`

await Bun.write(indexPath, nextIndex)
await Bun.write(swPath, nextSw)
console.log(`[stamp-web-version] app.js?v=${next} · sw floria-v${next} · hash ${hash}`)
