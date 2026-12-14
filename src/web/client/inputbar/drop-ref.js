// 拖拽引用落点：侧边浏览器 Pj15 条目卡、侧栏文件树条目拖到对话底栏时，
// 在 doc 末尾落一枚引用 md 链接（chip 由链接解析装饰）。
// 只接管各自自定义 MIME 与 text/plain 链接兜底，不碰 Files 拖拽（ctx-meter 负责）。
import { parseRefUrl, pj15Link, dirLink, fileLinkMarkdown } from '../core/mention-syntax.js'
import { composerAppendRef, composerAppendToken } from './composer-cm.js'
import { state } from '../engine/state.js'
/* @module inputbar/drop-ref.js */
  const PJ15_MIME = 'application/x-pj15-entry'
  const WKTREE_MIME = 'application/x-floria-wktree'
  // text/plain 兜底只认新格式 md 链接（旧令牌已废弃）。
  const PJ15_LINK_RE = /^\s*\[(?:\\.|[^\]\\])*\]\(floria:pj15\/[^)\s]*\)\s*$/

  function pj15Types(dt) {
    if (!dt || !dt.types) return false
    return Array.from(dt.types).includes(PJ15_MIME)
  }
  function overComposer(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY)
    return !!(el && el.closest && el.closest('#input-bar'))
  }
  // MIME JSON 优先；缺失时解析 text/plain 的令牌/`@Pj15:<ref>` 兜底。
  function readPj15(dt) {
    let raw = ''
    try { raw = dt.getData(PJ15_MIME) || '' } catch { /* 跨源类型不可读 */ }
    if (raw) {
      try {
        const p = JSON.parse(raw)
        if (p && (p.id || p.path)) {
          const path = String(p.path || '')
          const id = String(p.id || path.split('/').pop() || '')
          if (id) return { label: String(p.label || ''), id, kind: String(p.kind || 'file'), path, title: String(p.title || '') }
        }
      } catch { /* 坏 JSON 回落 text/plain */ }
    }
    let text = ''
    try { text = dt.getData('text/plain') || '' } catch { /* 忽略 */ }
    if (!PJ15_LINK_RE.test(text)) return null
    const m = /\]\((floria:pj15\/[^)\s]+)\)\s*$/.exec(text)
    const r = m ? parseRefUrl(m[1]) : null
    if (!r) return null
    const cut = String(r.ref || '').indexOf('/')
    return {
      label: cut >= 0 ? r.ref.slice(0, cut) : '',
      id: cut >= 0 ? r.ref.slice(cut + 1) : r.ref,
      kind: r.ekind, path: r.path, title: r.title,
    }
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
    composerAppendRef(pj15Link(f))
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
