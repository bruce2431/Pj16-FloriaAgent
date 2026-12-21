// 拖拽引用落点：侧边浏览器 Pj15 条目卡、侧栏文件树条目拖到对话底栏时，
// 在 doc 末尾落一枚引用 md 链接（chip 由链接解析装饰）。
// 只接管各自自定义 MIME，不碰 Files 拖拽（ctx-meter 负责）。
import { pj15Link, dirLink, fileLinkMarkdown } from '../core/mention-syntax.js'
import { composerAppendRef, composerAppendToken } from './composer-cm.js'
import { state } from '../engine/state.js'
/* @module inputbar/drop-ref.js */
  const PJ15_MIME = 'application/x-pj15-entry'
  const WKTREE_MIME = 'application/x-floria-wktree'

  function pj15Types(dt) {
    if (!dt || !dt.types) return false
    return Array.from(dt.types).includes(PJ15_MIME)
  }
  function overComposer(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY)
    return !!(el && el.closest && el.closest('#input-bar'))
  }
  function readPj15(dt) {
    let raw = ''
    try { raw = dt.getData(PJ15_MIME) || '' } catch { /* 跨源类型不可读 */ }
    if (!raw) return null
    try {
      const p = JSON.parse(raw)
      if (p && (p.id || p.path)) {
        const path = String(p.path || '')
        const id = String(p.id || path.split('/').pop() || '')
        if (id) return { label: String(p.label || ''), id, kind: String(p.kind || 'file'), path, title: String(p.title || '') }
      }
    } catch { /* 坏 JSON */ }
    return null
  }

  document.addEventListener('dragover', (e) => {
    if (!pj15Types(e.dataTransfer) || !overComposer(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }, true)

  document.addEventListener('drop', (e) => {
    if (!pj15Types(e.dataTransfer) || !overComposer(e)) return
    const f = readPj15(e.dataTransfer)
    if (!f) return
    e.preventDefault()
    e.stopPropagation()
    if (gateAwait) { toast('网关未就绪，稍后再试'); return }
    // 落真地址链接（复制/粘贴到浏览器即可打开）；解析不出地址则丢弃。
    resolvePj15Url(f).then((url) => {
      const link = pj15Link(url ? { ...f, href: url } : null)
      if (link) composerAppendRef(link)
    }).catch(() => {})
  }, true)

  // 侧栏文件树 → 底栏：路径口径 = 当前项目 label + 项目内相对路径（全局树即工作区根相对路径）。
  function wkTreeTypes(dt) {
    if (!dt || !dt.types) return false
    return Array.from(dt.types).includes(WKTREE_MIME)
  }
  function readWkTree(dt) {
    let raw = ''
    try { raw = dt.getData(WKTREE_MIME) || '' } catch { return null }
    if (!raw) return null
    try {
      const p = JSON.parse(raw)
      const path = String((p && p.path) || '').trim()
      return path ? { path, dir: !!(p && p.dir) } : null
    } catch { return null }
  }
  document.addEventListener('dragover', (e) => {
    if (!wkTreeTypes(e.dataTransfer) || !overComposer(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }, true)
  document.addEventListener('drop', (e) => {
    if (!wkTreeTypes(e.dataTransfer) || !overComposer(e)) return
    const f = readWkTree(e.dataTransfer)
    if (!f) return
    e.preventDefault()
    e.stopPropagation()
    if (gateAwait) { toast('网关未就绪，稍后再试'); return }
    const label = state.workProj || ''
    const full = label ? `${label}/${f.path}` : f.path
    composerAppendToken(f.dir ? dirLink(full) : fileLinkMarkdown(full))
  }, true)
