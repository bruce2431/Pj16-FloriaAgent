// @ 提及 / 引用 / 拖拽条目的唯一源码格式（2026-12-11 用户定案）：**标准 Markdown 链接**。
//   本地文件 `[名.md:12-20](路径.md#L12-L20)`、网络地址 `[文字](https://…)`、
//   应用内引用 `[显示文字](floria:<kind>/<payload>)`——session/plugin/skill/dir/quote(reply|pdf)；
//   Pj15 媒体条目 `[标题](<origin>/backend/<label>/app.html#/detail?type=&id=)` 直接是真地址。
// 图标不另存字段：一律由链接地址推导（floria: scheme → 图标；本地文件按扩展名）。
// 显示文字只取方括号内，链接地址永不上屏；百分号编码只留在 href 里，展示层解码。
// 旧令牌（[插件:X] / [会话:X|sid] / [@文件:…] / [@引用…] / [@Pj15:…]）**彻底废弃**，不再解析。
// 纯函数、无状态、无连接、无订阅（§12 core 叶子准入）：可被任意层依赖。唯一手改处，web/app.js 为生成物。

import { I, fileIcon } from './icons.js'
import { esc } from './util.js'
/* @module core/mention-syntax.js */
  // @mirror:ref-begin scheme
  const REF_SCHEME = 'floria:'
  // @mirror:ref-end scheme
  const MENTION_SESSION_ICON = I.dshChat
  // 插件/技能 chip 的图标：优先条目自声明图标（feature 层注入），未声明回落通用字形。
  // @mirror:ref-begin icon-resolver
  let refIconResolver = null
  function setRefIconResolver(fn) { refIconResolver = typeof fn === 'function' ? fn : null }
  function customRefIcon(kind, name) {
    if (!refIconResolver) return ''
    try { return refIconResolver(kind, name) || '' } catch (_) { return '' }
  }
  // @mirror:ref-end icon-resolver

  // ---------- md 链接文字 / 地址的转义 ----------
  // 链接文字里的 `\` 与 `]` 是 md 语法字符，按 CommonMark 反斜杠转义；展示端还原。
  function escapeMdLabel(s) {
    return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/\]/g, '\\]')
  }
  // @mirror:ref-begin unescape-label
  function unescapeMdLabel(s) {
    return String(s == null ? '' : s).replace(/\\(.)/g, '$1')
  }
  // @mirror:ref-end unescape-label
  // 地址字段的最小转义：只编码会拆坏 md 链接的字符（空格/括号/尖括号），中文与 `/` 原样保留，
  // 源码与模型侧都能直接读到真实路径。
  // encodeURIComponent 不编码括号（'(' / ')' 原样返回），但括号会拆坏 md 链接语法，必须显式编码。
  function encLoose(s) {
    return String(s == null ? '' : s).replace(/[ ()<>&#%+]/g, (c) =>
      c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c))
  }
  function encPath(p) {
    return String(p == null ? '' : p).split('/').map(encLoose).join('/')
  }
  // @mirror:ref-begin dec-path
  function decPath(p) {
    return String(p == null ? '' : p).split('/').map((s) => {
      try { return decodeURIComponent(s) } catch (_) { return s }
    }).join('/')
  }
  // @mirror:ref-end dec-path
  function mdLink(label, url) {
    return `[${escapeMdLabel(label)}](${url})`
  }
  // 路径字段的转义/解码（调用方自行决定是否内联进 URL）。
  function escapeMentionPath(p) {
    return String(p == null ? '' : p).replace(/\\/g, '\\\\').replace(/\]/g, '\\]')
  }
  function unescapeMentionPath(p) {
    return String(p == null ? '' : p).replace(/\\(.)/g, '$1')
  }

  // ---------- 链接构造（唯一序列化口集合） ----------
  function sessionLink(title, sid) {
    return mdLink(title || '未命名会话', `${REF_SCHEME}session/${sid ? encLoose(sid) : ''}`)
  }
  function pluginLink(name) {
    return mdLink(name, `${REF_SCHEME}plugin/${encLoose(name)}`)
  }
  function skillLink(name) {
    return mdLink(name, `${REF_SCHEME}skill/${encLoose(name)}`)
  }
  function dirLink(path) {
    const base = String(path || '').split('/').pop() || path
    return mdLink(base, `${REF_SCHEME}dir/${encPath(path)}`)
  }
  // Pj15 媒体条目：`[标题](<真地址>)`——地址 = /backend/<项目 label>/app.html#/detail?type=&id=，
  // 复制到浏览器即可打开；无解析出的地址（f.href 缺）则不落链接。
  function pj15Link(f) {
    if (!f || typeof f.href !== 'string' || !f.href) return ''
    return mdLink((f.title || f.id || '媒体'), f.href)
  }
  // Pj15 详情地址的唯一构造口（与 parseRefUrl 的 pj15url 分支成对）：
  // <origin>/backend/<项目 label>/app.html#/detail?type=&id=。最小转义（中文与 `/` 原样可读，
  // 只编码空格/括号/#/&/%/+）；kind 取 video/picture/fiction，media/file 视缺省。
  function pj15UrlOf(origin, projectLabel, f) {
    const label = String(projectLabel || '').trim()
    const key = String((f && (f.path || f.id)) || '').trim()
    if (!label || !key) return ''
    const kind = String((f && f.kind) || '').trim()
    const ekind = kind && kind !== 'media' && kind !== 'file' ? kind : 'video'
    const base = String(origin || '').replace(/\/+$/, '')
    return base + '/backend/' + encLoose(label) + '/app.html#/detail?type=' + encodeURIComponent(ekind) + '&id=' + encLoose(key)
  }
  // 回复引用：折叠形态 = 单枚 md 链接，原文放在地址的 body 字段（发送前由 unfoldQuoteBodies 还原成
  // 引用块 + 锚点）。链接文字 = 原文单行化；无原文退「引用自…」。
  function quoteReplyLink(idx, title, body) {
    // title 最小转义保持可读；body 必须全量编码（可能含换行/&/#/括号）。
    let q = 'title=' + encLoose(title || '')
    if (body) q += '&body=' + encodeURIComponent(String(body)).replace(/['()*!~]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    // 链接文字恒为来源标签：原文只在地址的 body 字段里（显示与发送都由它还原），
    // 避免原文里的 md 记号在行内渲染阶段被改写。
    const label = `引用自「${title || '本会话'}」· 第 ${Number(idx) || 0} 条回复`
    return mdLink(label, `${REF_SCHEME}quote/reply/${Number(idx) || 0}?${q}`)
  }
  function quotePdfLink(path, p0, p1, body) {
    const name = String(path || '').split('/').pop()
    const pages = p0 ? ' · 第 ' + p0 + (p1 && p1 !== p0 ? '-' + p1 : '') + ' 页' : ''
    const parts = []
    if (p0) parts.push('p0=' + p0)
    if (p1) parts.push('p1=' + p1)
    if (body) parts.push('body=' + encodeURIComponent(String(body)).replace(/['()*!~]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()))
    // 同回复引用：链接文字只放来源标签，原文进 body 字段。
    const label = `引用自 ${name}${pages}`
    return mdLink(label, `${REF_SCHEME}quote/pdf/${encPath(path)}${parts.length ? '?' + parts.join('&') : ''}`)
  }
  // 文件引用的统一形态 = 标准 Markdown 行内链接：[`文件名`](路径#L12-L20)。
  // 链接文字用行内代码包裹，避免文件名里的 md 记号被行内渲染改写；URL 用 encodeURI（括号再补编码）。
  function fileLinkMarkdown(p, l0, l1) {
    const s = String(p == null ? '' : p)
    const base = s.split('/').pop()
    const range = l0 ? `${l0}${l1 && l1 !== l0 ? '-' + l1 : ''}` : ''
    if (!base) return ''
    // 只编码会拆坏 md 链接/片段语义的字符（空格/括号/尖括号/#/&/%）；中文原样保留。
    const url = encPath(s) + (range ? '#L' + range : '')
    return '[\u0060' + escapeMdLabel(base) + '\u0060](' + url + ')'
  }
  // PDF 引用的来源链接：位置粒度 = 路径 + 页码（`#p7` / `#p7-9`）。
  function pdfLinkMarkdown(p, p0, p1) {
    const s = String(p == null ? '' : p)
    const base = s.split('/').pop() || s
    const pages = p0 ? ` · 第 ${p0}${p1 && p1 !== p0 ? '-' + p1 : ''} 页` : ''
    const url = encPath(s) + (p0 ? `#p${p0}${p1 && p1 !== p0 ? '-' + p1 : ''}` : '')
    return '[\u0060' + escapeMdLabel(base + pages) + '\u0060](' + url + ')'
  }
  // 引用原文的 Markdown 形态：逐行引用块（发给模型的原文必须可读）。
  function quoteBlockMarkdown(text) {
    return String(text == null ? '' : text).replace(/\r\n/g, '\n').replace(/\s+$/, '')
      .split('\n').map((l) => (l ? '> ' + l : '>')).join('\n')
  }

  // ---------- 地址 → 引用类型（唯一解析口；图标由它推导） ----------
  // @mirror:ref-begin parse-ref
  function parseRefUrl(url) {
    const u = String(url == null ? '' : url)
    if (!u.startsWith(REF_SCHEME)) {
      // Pj15 详情真地址：/backend/<项目 label>/app.html#/detail?type=&id=（可带 origin）。
      const m = /^(?:https?:\/\/[^/?#]+)?\/backend\/([^/?#]+)\/app\.html#\/detail\?(.*)$/i.exec(u)
      if (!m) return null
      let q = null
      try { q = new URLSearchParams(m[2]) } catch (_) { q = null }
      const id = (q && q.get('id')) || ''
      if (!id) return null
      return { kind: 'pj15url', href: u, id, ekind: (q && q.get('type')) || 'video', title: (q && q.get('title')) || '', label: decPath(m[1]) }
    }
    const rest = u.slice(REF_SCHEME.length)
    const qi = rest.indexOf('?')
    const head = qi >= 0 ? rest.slice(0, qi) : rest
    const qs = qi >= 0 ? rest.slice(qi + 1) : ''
    let q = null
    try { q = new URLSearchParams(qs) } catch (_) { q = null }
    const seg = head.split('/')
    const kind = seg[0]
    if (kind === 'session') return { kind: 'session', sid: decPath(seg.slice(1).join('/')) }
    if (kind === 'plugin') return { kind: 'plugin', name: decPath(seg.slice(1).join('/')) }
    if (kind === 'skill') return { kind: 'skill', name: decPath(seg.slice(1).join('/')) }
    if (kind === 'dir') return { kind: 'dir', path: decPath(seg.slice(1).join('/')) }
    if (kind === 'quote' && seg[1] === 'reply') {
      return {
        kind: 'quote', qkind: 'reply', idx: Number(seg[2]) || 0,
        title: (q && q.get('title')) || '', body: (q && q.get('body')) || '',
      }
    }
    if (kind === 'quote' && seg[1] === 'pdf') {
      return {
        kind: 'quote', qkind: 'pdf', path: decPath(seg.slice(2).join('/')),
        p0: Number(q && q.get('p0')) || 0,
        p1: Number(q && q.get('p1')) || 0,
        body: (q && q.get('body')) || '',
      }
    }
    return null
  }
  // @mirror:ref-end parse-ref

  // ---------- 渲染：引用链接 → chip（图标由解析结果推导，地址永不上屏） ----------
  // 契约：text = **已 HTML 转义且已 md 转义**的链接文字（mdInline 的 s 或 refChipDom 的 esc(text)）。
  // 标签原样入 HTML；只有从 URL 解码出的字段（body/title/name/path）才在这里 esc。
  // @mirror:ref-begin ref-chip
  function refChipHtml(url, text) {
    const r = parseRefUrl(url)
    if (!r) return ''
    const shown = collapse(unescapeMdLabel(text))
    if (r.kind === 'pj15url') {
      const label = shown || esc(r.title || String(r.id).split('/').pop() || r.id)
      const icon = fileIcon(r.id)
      const href = esc(r.href)
      return `<a class="mention-chip m-path m-pj15" href="${href}" data-mjump="pj15" data-mhref="${href}" title="${esc(r.id)}" target="_blank" rel="noopener"><span class="mc-ic">${icon}</span><span class="mc-t">${label}</span></a>`
    }
    if (r.kind === 'session') {
      const label = shown || '未命名会话'
      return `<span class="mention-chip m-session" data-mjump="session" data-msid="${esc(r.sid)}" title="${label}"><span class="mc-ic">${MENTION_SESSION_ICON}</span><span class="mc-t">${label}</span></span>`
    }
    if (r.kind === 'plugin' || r.kind === 'skill') {
      const icon = customRefIcon(r.kind, r.name) || (r.kind === 'skill' ? I.dshSkill : I.dshPlugin)
      const label = shown || esc(r.name)
      return `<span class="mention-chip m-plugin" data-mjump="plugin" data-mname="${esc(r.name)}" title="${label}"><span class="mc-ic">${icon}</span><span class="mc-t">${label}</span></span>`
    }
    if (r.kind === 'dir') {
      const label = shown || esc(String(r.path).split('/').pop())
      return `<span class="mention-chip m-path" data-mjump="path" data-mname="${esc(r.path)}" data-mptype="dir" title="${esc(r.path)}"><span class="mc-ic">${I.dshFolder}</span><span class="mc-t">${label}</span></span>`
    }
    if (r.kind === 'quote' && r.qkind === 'reply') {
      const where = `引用自「${r.title || '本会话'}」· 第 ${r.idx} 条回复`
      const body = esc(String(r.body || '').replace(/\s+/g, ' ').trim())
      return `<span class="mention-chip m-ref${body ? ' m-quote' : ''}" data-qjump="reply" data-qidx="${r.idx}" title="${esc(where)}（点击跳转）"><span class="mc-ic">${MENTION_SESSION_ICON}</span><span class="mc-t">${body || esc(where)}</span></span>`
    }
    if (r.kind === 'quote' && r.qkind === 'pdf') {
      const name = String(r.path || '').split('/').pop()
      const pages = r.p0 ? ' · 第 ' + r.p0 + (r.p1 && r.p1 !== r.p0 ? '-' + r.p1 : '') + ' 页' : ''
      const where = `引用自 ${name}${pages}`
      const body = esc(String(r.body || '').replace(/\s+/g, ' ').trim())
      return `<span class="mention-chip m-ref${body ? ' m-quote' : ''}" data-qjump="file" data-qpath="${esc(r.path)}" data-ql0="${r.p0 || ''}" title="${esc(where)}"><span class="mc-ic">${fileIcon(r.path)}</span><span class="mc-t">${body || esc(where)}</span></span>`
    }
    return ''
  }
  // @mirror:ref-end ref-chip
  // DOM 版：variant='input' = 底栏输入栏 chip（类名 `.mention` + `.m-ic/.m-nm`，与 @ 落地件完全同观感）；
  // 缺省 = 消息区 chip（复用 refChipHtml 的 `.mention-chip` 结构）。同一解析，两处只差外壳类名。
  function refChipDom(url, text, opts) {
    const r = parseRefUrl(url)
    if (!r) return null
    const shown = collapse(unescapeMdLabel(text))
    if (opts && opts.variant === 'input') return inputChipDom(r, shown)
    const tmp = document.createElement('span')
    tmp.innerHTML = refChipHtml(url, esc(text)) // 输入的是文档原文：先 HTML 转义再交给同一构造器
    return tmp.firstElementChild
  }
  function inputChipDom(r, shown) {
    const chip = document.createElement('span')
    chip.className = 'mention'
    let icon = ''
    let label = shown
    let title = ''
    if (r.kind === 'session') {
      chip.dataset.kind = 'session'
      chip.dataset.name = shown
      if (r.sid) chip.dataset.sid = r.sid
      icon = MENTION_SESSION_ICON
    } else if (r.kind === 'plugin' || r.kind === 'skill') {
      chip.dataset.kind = r.kind
      chip.dataset.name = r.name
      icon = customRefIcon(r.kind, r.name) || (r.kind === 'skill' ? I.dshSkill : I.dshPlugin)
    } else if (r.kind === 'dir') {
      chip.dataset.kind = 'path'
      chip.dataset.name = r.path
      chip.dataset.ptype = 'dir'
      icon = I.dshFolder
      label = shown || String(r.path).split('/').pop()
    } else if (r.kind === 'pj15url') {
      chip.dataset.kind = 'pj15url'
      chip.dataset.mjump = 'pj15'
      chip.dataset.mhref = r.href
      icon = fileIcon(r.id)
      label = shown || r.title || String(r.id).split('/').pop() || r.id
      title = r.id
    } else if (r.kind === 'quote' && r.qkind === 'reply') {
      const body = String(r.body || '').replace(/\s+/g, ' ').trim()
      chip.className = 'mention ref' + (body ? ' m-quote' : '')
      chip.dataset.qjump = 'reply'
      chip.dataset.qidx = String(r.idx)
      icon = MENTION_SESSION_ICON
      label = body || `引用自「${r.title || '本会话'}」· 第 ${r.idx} 条回复`
      title = `引用自「${r.title || '本会话'}」· 第 ${r.idx} 条回复`
    } else if (r.kind === 'quote' && r.qkind === 'pdf') {
      const body = String(r.body || '').replace(/\s+/g, ' ').trim()
      const name = String(r.path || '').split('/').pop()
      const pages = r.p0 ? ' · 第 ' + r.p0 + (r.p1 && r.p1 !== r.p0 ? '-' + r.p1 : '') + ' 页' : ''
      chip.className = 'mention ref' + (body ? ' m-quote' : '')
      chip.dataset.qjump = 'file'
      chip.dataset.qpath = r.path
      chip.dataset.ql0 = String(r.p0 || '')
      icon = fileIcon(r.path)
      label = body || `引用自 ${name}${pages}`
      title = `引用自 ${name}${pages}`
    } else {
      return null
    }
    if (title) chip.title = title
    const ic = document.createElement('span')
    ic.className = 'm-ic'
    ic.innerHTML = icon
    const nm = document.createElement('span')
    nm.className = 'm-nm'
    nm.textContent = label
    chip.appendChild(ic)
    chip.appendChild(nm)
    return chip
  }
  // @mirror:ref-begin collapse
  function collapse(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim() }
  // @mirror:ref-end collapse

  // ---------- 发送口：折叠链接 → 引用块 + 锚点（模型读原文，不是百分号编码） ----------
  function unfoldQuoteBodies(text) {
    return String(text || '')
      .replace(/\[((?:\\.|[^\]\\])*)\]\(floria:quote\/reply\/(\d+)\?([^)\s]*)\)/g, (m, _label, idx, qs) => {
        let q
        try { q = new URLSearchParams(qs) } catch (_) { q = null }
        const body = (q && q.get('body')) || ''
        const title = (q && q.get('title')) || ''
        const anchor = `[引用自「${title || '本会话'}」· 第 ${idx} 条回复](floria:quote/reply/${idx})`
        return body ? anchor + '\n\n' + quoteBlockMarkdown(body) : anchor
      })
      .replace(/\[((?:\\.|[^\]\\])*)\]\(floria:quote\/pdf\/([^?)\s]+)\?([^)\s]*)\)/g, (m, _label, penc, qs) => {
        let q
        try { q = new URLSearchParams(qs) } catch (_) { q = null }
        const body = (q && q.get('body')) || ''
        const p0 = Number(q && q.get('p0')) || 0
        const p1 = Number(q && q.get('p1')) || 0
        const name = decPath(penc).split('/').pop()
        const pages = p0 ? ' · 第 ' + p0 + (p1 && p1 !== p0 ? '-' + p1 : '') + ' 页' : ''
        const anchor = `[引用自 ${name}${pages}](floria:quote/pdf/${penc})`
        return body ? anchor + '\n\n' + quoteBlockMarkdown(body) : anchor
      })
  }
  // 路径换算唯一实现（2026-12-14）：joinFsPath = 基址 + 相对路径拼接并折叠 . / ..（保留盘符）；
  // relPathBetween = 目标相对基址的 ../ 形态（跨盘符原样返回绝对路径）。mention-nav / send 共用。
  function joinFsPath(base, rel) {
    const b = String(base || '').replace(/\\/g, '/').replace(/\/+$/, '')
    const r = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '')
    if (/^[A-Za-z]:\//.test(r) || r.startsWith('/')) return r
    const combined = b ? b + '/' + r : r
    const m = /^([A-Za-z]:)\//.exec(combined)
    const rest = combined.slice(m ? m[0].length : (combined.startsWith('/') ? 1 : 0))
    const segs = []
    for (const seg of rest.split('/')) {
      if (!seg || seg === '.') continue
      if (seg === '..') { if (segs.length) segs.pop(); continue }
      segs.push(seg)
    }
    return (m ? m[1] + '/' : '/') + segs.join('/')
  }

  function relPathBetween(fromDir, toPath) {
    const seg = (p) => String(p).replace(/\\/g, '/').split('/').filter((s) => s.length > 0)
    const a = seg(fromDir)
    const b = seg(toPath)
    if (a[0] && b[0] && /^[a-z]:$/i.test(a[0]) && /^[a-z]:$/i.test(b[0]) && a[0].toLowerCase() !== b[0].toLowerCase()) return String(toPath)
    let i = 0
    while (i < a.length && i < b.length && a[i].toLowerCase() === b[i].toLowerCase()) i++
    return '../'.repeat(Math.max(0, a.length - i)) + b.slice(i).join('/')
  }

  // 底栏 doc 存折叠形态；发送时展开。setText 保持原样（新格式无需块→折叠改写）。
  function foldQuoteBodies(text) { return String(text == null ? '' : text) }

export {
  MENTION_SESSION_ICON,
  joinFsPath,
  relPathBetween,
  REF_SCHEME,
  collapse,
  decPath,
  dirLink,
  encLoose,
  encPath,
  escapeMdLabel,
  escapeMentionPath,
  fileLinkMarkdown,
  foldQuoteBodies,
  mdLink,
  parseRefUrl,
  pdfLinkMarkdown,
  pj15Link,
  pj15UrlOf,
  pluginLink,
  quoteBlockMarkdown,
  quotePdfLink,
  quoteReplyLink,
  refChipDom,
  refChipHtml,
  setRefIconResolver,
  sessionLink,
  skillLink,
  unescapeMdLabel,
  unescapeMentionPath,
  unfoldQuoteBodies,
}
