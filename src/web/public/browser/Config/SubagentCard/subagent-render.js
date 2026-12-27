/* 子代理转录 · 消息流渲染（2026-11-30）
 * 移植自 Floria 主应用消息流：
 *   src/web/client/core/markdown.js、core/math-spec.js、core/mention-syntax.js、core/util.js、
 *   src/web/client/chat/messages.js、chat/messages/renderer.js、chat/messages/msg-actions.js、
 *   chat/messages/change-card.js、chat/messages/icons.js、chat/messages/usage.js
 * 只做静态转录渲染（无 SSE / 无 live 状态 / 无输入栏）：messagesHtml(messages, {running, session})。
 * 共享包：window.FloriaWeb（I / changesCardHtml）、window.FloriaCM6（fileIcon / highlightCode /
 * linkIcon / parseFileLink / attLinkLabel）；KaTeX 由页面脚本提供。
 * 公开面：window.UIDesignSubagentRender = { messagesHtml, bindDelegates }
 */
(function (global) {
  'use strict'

  const FW = global.FloriaWeb || {}
  const CM = global.FloriaCM6 || {}
  const I = FW.I || {}
  const fileIcon = CM.fileIcon || function () { return '' }
  const CTX = { session: '' }

  // ---------- 基础 ----------
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

  // ---------- 数学公式 ----------
  const MATH_SRC_BLOCK_DOLLAR = '\\$\\$([\\s\\S]+?)\\$\\$'
  const MATH_SRC_BLOCK_BRACKET = '\\\\\\[([\\s\\S]+?)\\\\\\]'
  const MATH_SRC_INLINE_PAREN = '\\\\\\(([\\s\\S]+?)\\\\\\)'
  const MATH_SRC_INLINE_DOLLAR = '\\$([^$\\n]+?)\\$'
  const mathInlineOk = (body) => !/^\s/.test(body) && !/\s$/.test(body) &&
    !(/^\d/.test(body) && !/[\\^_{}]/.test(body))
  const MATH_PH = /\u0002(\d+)\u0002/g
  let mathStore = null
  function renderMath(body, displayMode) {
    try {
      if (!global.katex) return null
      return global.katex.renderToString(body, { displayMode, throwOnError: false, strict: false })
    } catch (_) { return null }
  }
  function extractMath(src) {
    mathStore = null
    if (!global.katex) return src
    mathStore = []
    const masked = []
    let s = src.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (m) => { masked.push(m); return `\u0003${masked.length - 1}\u0003` })
    s = s.replace(/`[^`\n]*`/g, (m) => { masked.push(m); return `\u0003${masked.length - 1}\u0003` })
    const put = (body, block) => {
      const html = renderMath(body, block)
      if (!html) return null
      mathStore.push({ html, src: body, block })
      const ph = `\u0002${mathStore.length - 1}\u0002`
      return block ? `\n${ph}\n` : ph
    }
    s = s.replace(new RegExp(MATH_SRC_BLOCK_DOLLAR, 'g'), (m, body) => put(body, true) ?? m)
    s = s.replace(new RegExp(MATH_SRC_BLOCK_BRACKET, 'g'), (m, body) => put(body, true) ?? m)
    s = s.replace(new RegExp(MATH_SRC_INLINE_PAREN, 'g'), (m, body) => put(body, false) ?? m)
    s = s.replace(new RegExp(MATH_SRC_INLINE_DOLLAR, 'g'), (m, body) => (mathInlineOk(body) ? (put(body, false) ?? m) : m))
    return s.replace(/\u0003(\d+)\u0003/g, (_, i) => masked[+i])
  }
  function restoreMath(s) {
    return mathStore ? s.replace(MATH_PH, (_, i) => mathStore[+i].html) : s
  }
  function phAttr(s) {
    return mathStore ? String(s).replace(MATH_PH, (_, i) => {
      const m = mathStore[+i]
      return m.block ? '$$' + esc(m.src) + '$$' : '$' + esc(m.src) + '$'
    }) : String(s)
  }
  function mdAttr(raw) {
    return raw ? ` data-md="${phAttr(raw)}"` : ''
  }

  // ---------- 围栏代码块 ----------
  const CB_WRAP_KEY = 'floria-code-wrap'
  let cbWrapOn = true
  const CB_ICON_COPY = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>'
  const CB_ICON_WRAP = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M4 12h13a3 3 0 0 1 0 6h-3"/><path d="M17 15l-3 3 3 3"/><path d="M4 18h6"/></svg>'
  function highlightCodeHtml(raw, lang) {
    if (!CM.highlightCode || !lang) return null
    try {
      const r = CM.highlightCode(raw, lang)
      return r && r.html ? r.html : null
    } catch (_) { return null }
  }
  function renderCodeBlock(f, lang, text) {
    const tag = lang ? `<span class="code-lang">${lang}</span>` : '<span class="code-lang">代码</span>'
    const hi = highlightCodeHtml(unesc(text), lang)
    const body = hi != null ? hi : text
    const head = '<div class="code-head">' + tag +
      `<div class="code-acts"><button type="button" class="code-btn cb-wrap" title="切换自动换行" aria-label="切换自动换行">${CB_ICON_WRAP}</button>` +
      `<button type="button" class="code-btn cb-copy" title="复制" aria-label="复制">${CB_ICON_COPY}</button></div></div>`
    return `<div class="code-block${cbWrapOn ? ' wrap' : ''}"${mdAttr(f)}${hi != null ? ' data-lang="' + lang + '"' : ''}>${head}<pre><code>${body}</code></pre></div>`
  }
  function toggleCodeWrap() {
    cbWrapOn = !cbWrapOn
    document.querySelectorAll('.code-block').forEach((el) => el.classList.toggle('wrap', cbWrapOn))
    return cbWrapOn
  }

  // ---------- @ 提及 / 引用令牌 ----------
  const MENTION_PLUGIN_RE = /\[插件:([^\]]+)\]/g
  const MENTION_SESSION_RE = /\[会话:([^\]]+)\]/g
  const MENTION_PATH_RE = /\[@(目录|文件):((?:[^\]\\\n]|\\.)+)\]/g
  const QUOTE_REF_RE = /\[@引用:([^\]#]+?)(?:#L(\d+)-L?(\d+))?\]/g
  const QUOTE_REPLY_RE = /\[@引用回复:(\d+)\|([^\]|]*)(?:\|([^\]]*))?\]/g
  const QUOTE_PDF_RE = /\[@引用PDF:([^\]#|]+?)(?:#p(\d+)(?:-p?(\d+))?)?(?:\|([^\]]*))?\]/g
  const MENTION_SESSION_ICON = I.dshChat || ''
  function splitSessionToken(v) {
    const i = String(v).indexOf('|')
    return i >= 0 ? { title: String(v).slice(0, i), sid: String(v).slice(i + 1) } : { title: String(v), sid: '' }
  }
  function unescapeMentionPath(p) {
    return String(p == null ? '' : p).replace(/\\(.)/g, '$1')
  }
  // @mirror:ref-begin generated（由 scripts/gen-subagent-render.ts 从 core/mention-syntax.js 生成，勿手改）
  const REF_SCHEME = 'floria:'
  let refIconResolver = null
  function setRefIconResolver(fn) { refIconResolver = typeof fn === 'function' ? fn : null }
  function customRefIcon(kind, name) {
    if (!refIconResolver) return ''
    try { return refIconResolver(kind, name) || '' } catch (_) { return '' }
  }
  function unescapeMdLabel(s) {
    return String(s == null ? '' : s).replace(/\\(.)/g, '$1')
  }
  function decPath(p) {
    return String(p == null ? '' : p).split('/').map((s) => {
      try { return decodeURIComponent(s) } catch (_) { return s }
    }).join('/')
  }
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
  function collapse(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim() }
  // @mirror:ref-end generated
  function mentionChipHtml(kind, name, ptype) {
    if (kind === 'path') {
      const full = unescapeMentionPath(name)
      const label = full.split('/').pop()
      const icon = ptype === 'dir' ? (I.dshFolder || '') : fileIcon(full)
      return `<span class="mention-chip m-path" title="${full}" data-mjump="path" data-mname="${name}" data-mptype="${ptype === 'dir' ? 'dir' : 'file'}"><span class="mc-ic">${icon}</span><span class="mc-t">${label}</span></span>`
    }
    if (kind === 'session') {
      const title = splitSessionToken(name).title
      return `<span class="mention-chip m-session" data-mjump="session" data-mname="${name}"><span class="mc-ic">${MENTION_SESSION_ICON}</span><span class="mc-t">${title}</span></span>`
    }
    return `<span class="mention-chip m-plugin" data-mjump="plugin" data-mname="${name}"><span class="mc-ic">${I.dshPlugin || ''}</span><span class="mc-t">${name}</span></span>`
  }
  const quoteEscChars = /['()*!~]/g
  function encodeQuoteBody(s) {
    return encodeURIComponent(String(s == null ? '' : s))
      .replace(quoteEscChars, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  }
  function decodeQuoteBody(s) {
    const raw = String(s == null ? '' : s)
    if (!raw) return ''
    try { return decodeURIComponent(raw) } catch (_) { return raw }
  }
  const QUOTE_REPLY_BODY_RE = /\[@引用回复:(\d+)\|([^\]]*)\]([\s\S]*?)\[\/引用回复\]/g
  const QUOTE_PDF_BODY_RE = /(\[@引用PDF:[^\]]*\])([\s\S]*?)\[\/引用PDF\]/g
  function foldQuoteBodies(text) {
    const clean = (body) => String(body == null ? '' : body).replace(/^\s+|\s+$/g, '')
    const withBody = (token, body) => token.replace(/\]$/, '|' + encodeQuoteBody(clean(body)) + ']')
    return String(text || '')
      .replace(QUOTE_REPLY_BODY_RE, (m, idx, title, body) => withBody(`[@引用回复:${idx}|${title}]`, body))
      .replace(QUOTE_PDF_BODY_RE, (m, token, body) => withBody(token, body))
  }
  function quoteRefChipHtml(path, l0, l1) {
    const name = String(path).split('/').pop()
    const range = l0 ? ':' + l0 + (l1 && l1 !== l0 ? '-' + l1 : '') : ''
    return `<span class="mention-chip m-ref" data-qjump="file" data-qpath="${path}" data-ql0="${l0 || ''}" title="${path}${range}"><span class="mc-ic">${fileIcon(path)}</span><span class="mc-t">引用自 ${name}${range}</span></span>`
  }
  function quoteReplyChipHtml(idx, title, bodyEnc) {
    const t = String(title || '').trim() || '本会话'
    const where = `引用自「${t}」· 第 ${idx} 条回复`
    const n = Number(idx) || 0
    const body = decodeQuoteBody(bodyEnc)
    if (body) {
      return `<span class="mention-chip m-ref m-quote" data-qjump="reply" data-qidx="${n}" title="${where}"><span class="mc-ic">${MENTION_SESSION_ICON}</span><span class="mc-t">${esc(body)}</span></span>`
    }
    return `<span class="mention-chip m-ref" data-qjump="reply" data-qidx="${n}" title="${where}"><span class="mc-ic">${MENTION_SESSION_ICON}</span><span class="mc-t">${where}</span></span>`
  }
  function quotePdfChipHtml(path, p0, p1, bodyEnc) {
    const name = String(path).split('/').pop()
    const pages = p0 ? ' · 第 ' + p0 + (p1 && p1 !== p0 ? '-' + p1 : '') + ' 页' : ''
    const where = `引用自 ${name}${pages}`
    const body = decodeQuoteBody(bodyEnc)
    if (body) {
      return `<span class="mention-chip m-ref m-quote" title="${where}"><span class="mc-ic">${fileIcon(path)}</span><span class="mc-t">${esc(body)}</span></span>`
    }
    return `<span class="mention-chip m-ref" title="${where}"><span class="mc-ic">${fileIcon(path)}</span><span class="mc-t">${where}</span></span>`
  }

  // ---------- Markdown ----------
  const MD_LINK_OK = (u) => /^(https?:)?\/\//.test(u) || /^[a-z0-9][a-z0-9./_-]*$/i.test(u)
  const MD_IMG_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpe?g|webp|gif)$/
  const MD_ATT_CODE = /^file-cache\/[^)\s]+$/
  const linkGlyph = (u) => {
    const raw = unesc(u)
    if (!/^https?:\/\//i.test(raw)) return ''
    return CM.linkIcon ? CM.linkIcon(raw) : ''
  }
  function mdInline(s) {
    const codes = []
    s = s.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000' })
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>')
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, code) => {
      if (MD_ATT_CODE.test(code)) {
        const aurl = '/gateway/' + code + (CTX.session ? '?sid=' + encodeURIComponent(CTX.session) : '')
        return `<img class="msg-img md-att-img" loading="lazy" alt="${alt}" src="${esc(aurl)}">`
      }
      if (/^https?:\/\/[^\s]+$/i.test(code)) return `<img class="msg-img md-img" loading="lazy" alt="${alt}" src="${code}">`
      // 子代理转录里 AI 生成图代号无法可靠解析项目根，保留原文
      return `![${alt}](${code})`
    })
    s = s.replace(/\[((?:\\.|[^\]\\])+)\]\(((?:\\.|[^)\s])+)\)/g, (_, t, u) => {
      if (MD_ATT_CODE.test(u)) {
        const ph = /^\u0000(\d+)\u0000$/.exec(t)
        const raw = ph ? (codes[+ph[1]] || '') : t
        const label = CM.attLinkLabel ? CM.attLinkLabel(raw, u) : raw
        let shown = u
        try { shown = decodeURI(u) } catch (_) { /* 非法编码原样 */ }
        return `<span class="mention-chip m-path m-att" title="${shown}"><span class="mc-ic">${fileIcon(u)}</span><span class="mc-t">${label}</span></span>`
      }
      if (parseRefUrl(u)) return refChipHtml(u, t)
      const fl = CM.parseFileLink ? CM.parseFileLink(u) : null
      if (fl) {
        const ph = /^\u0000(\d+)\u0000$/.exec(t)
        const raw = ph ? (codes[+ph[1]] || '') : t
        const label = String(raw).trim().replace(/^`(.*)`$/, '$1').trim() || fl.base
        const disp = fl.line ? `${label}:${fl.line}${fl.lineEnd !== fl.line ? '-' + fl.lineEnd : ''}` : label
        return `<span class="mention-chip m-path" title="${fl.path}${fl.line ? ':' + fl.line : ''}" data-mjump="path" data-mname="${fl.path}" data-mline="${fl.line || 0}" data-mptype="file"><span class="mc-ic">${fileIcon(fl.path)}</span><span class="mc-t">${disp}</span></span>`
      }
      return MD_LINK_OK(u) ? `<a href="${u}" target="_blank" rel="noopener">${linkGlyph(u)}${t}</a>` : t
    })
    s = s.replace(/(^|[^\w.\-/:@?=&%#~+])(https?:\/\/[^\s<)\u2000-\u206f\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+)/g, (_, p, u) => p + `<a href="${u}" target="_blank" rel="noopener">${linkGlyph(u)}${u}</a>`)
    // 旧令牌彻底废弃：不再解析，按普通文本呈现。
    s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[+i]}</code>`)
    return restoreMath(s)
  }
  function mdHtml(src) {
    if (!src) return ''
    const lines = esc(extractMath(String(src))).split('\n')
    let html = ''
    let para = []
    let paraRaw = []
    const flushPara = () => {
      if (para.length) {
        html += `<p${mdAttr(paraRaw.join('\n'))}>${para.join('<br>')}</p>`
        para = []
        paraRaw = []
      }
    }
    let inCode = false, codeLang = '', codeBuf = []
    const CHART_BOOT = '<style>html,body{margin:0;padding:0;background:transparent}</style>' +
      '<script>(function(){var p=function(){try{var b=document.body;parent.postMessage({__chartH:Math.max(b?b.scrollHeight:0,document.documentElement.scrollHeight)},"*")}catch(_){}};' +
      'if(window.ResizeObserver)new ResizeObserver(p).observe(document.documentElement);addEventListener("load",p);p()})()</scr' + 'ipt>'
    function chartSplit(buf) {
      let mode = null, hasHtml = false, hasAscii = false, html = [], ascii = []
      for (const line of buf) {
        const t = line.trim()
        if (t === '%%html') { mode = 'html'; hasHtml = true; continue }
        if (t === '%%ascii') { mode = 'ascii'; hasAscii = true; continue }
        if (mode === 'html') html.push(line)
        else if (mode === 'ascii') ascii.push(line)
      }
      return { html: html.join('\n'), ascii: ascii.join('\n'), hasHtml, hasAscii }
    }
    const closeCode = (closed) => {
      if (!inCode) return
      const raw = codeBuf.join('\n')
      const fence = '```' + codeLang + '\n' + raw + '\n```'
      const sec = (codeLang === 'chart' && closed) ? chartSplit(codeBuf) : null
      const mathHtml = (closed && codeLang === 'math') ? renderMath(unesc(raw), true) : null
      if (sec && sec.hasHtml && sec.html.trim()) {
        html += `<div class="chart-embed"${mdAttr(fence)}><div class="chart-bar"><span class="chart-tag">CHART</span><button type="button" class="chart-src" title="切换 图表/源码">源码</button></div><iframe class="chart-frame" sandbox="allow-scripts" srcdoc="${sec.html}${esc(CHART_BOOT)}"></iframe><pre class="chart-raw"><code>${raw}</code></pre></div>`
      } else if (mathHtml) {
        html += `<div class="math-block"${mdAttr(fence)}>${mathHtml}</div>`
      } else {
        html += renderCodeBlock(fence, codeLang, raw)
      }
      codeBuf = []; codeLang = ''; inCode = false
    }
    let list = null
    const closeList = () => { if (list) { html += `</${list}>`; list = null } }
    const isSep = (r) => { const x = r.replace(/\|/g, '').replace(/[\s:-]/g, ''); return x === '' && r.includes('-') }
    const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
    const TASK_RE = /^\[([ xX])\]\s+(.*)$/
    const taskBox = (n, mark) => `<input type="checkbox" class="md-task-checkbox" data-task-line="${n}"${mark !== ' ' ? ' checked' : ''} disabled>`

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const t = line.trim()
      if (!t) { flushPara(); closeList(); continue }
      if (/^```/.test(t)) {
        if (inCode) { closeCode(true) } else { inCode = true; codeLang = t.slice(3).trim() }
        continue
      }
      if (inCode) { codeBuf.push(line); continue }
      const mblk = /^\u0002(\d+)\u0002$/.exec(t)
      if (mblk) { flushPara(); closeList(); const mm = mathStore[+mblk[1]]; html += `<div class="math-block"${mdAttr('$$' + esc(mm.src) + '$$')}>${mm.html}</div>`; continue }
      const h = /^(#{1,4})\s+(.*)$/.exec(t)
      if (h) { flushPara(); closeList(); html += `<h${h[1].length}${mdAttr(t)}>${mdInline(h[2])}</h${h[1].length}>`; continue }
      if (t.startsWith('&gt;')) {
        flushPara(); closeList()
        html += `<blockquote${mdAttr(t)}>${mdInline(t.replace(/^&gt;\s?/, ''))}</blockquote>`
        continue
      }
      if (/^[-*+]\s+/.test(t)) {
        flushPara()
        if (list !== 'ul') { closeList(); list = 'ul'; html += '<ul>' }
        const body = t.replace(/^[-*+]\s+/, '')
        const tk = TASK_RE.exec(body)
        html += `<li${mdAttr(t)}>${tk ? taskBox(i + 1, tk[1]) : ''}${mdInline(tk ? tk[2] : body)}</li>`
        continue
      }
      if (/^\d+[.)]\s+/.test(t)) {
        flushPara()
        if (list !== 'ol') {
          closeList(); list = 'ol'
          const n = parseInt(t, 10) || 1
          html += n > 1 ? `<ol start="${n}">` : '<ol>'
        }
        const body = t.replace(/^\d+[.)]\s+/, '')
        const tk = TASK_RE.exec(body)
        html += `<li${mdAttr(t)}>${tk ? taskBox(i + 1, tk[1]) : ''}${mdInline(tk ? tk[2] : body)}</li>`
        continue
      }
      if (/^(-{3,}|\*{3,})$/.test(t)) { flushPara(); closeList(); html += `<hr${mdAttr(t)}>`; continue }
      if (t.startsWith('|') && lines[i + 1] && isSep(lines[i + 1].trim())) {
        flushPara(); closeList()
        const tbl = [t]
        let tHtml = `<table><thead><tr>` + cells(t).map((c) => `<th>${mdInline(c)}</th>`).join('') + '</tr></thead><tbody>'
        i += 1
        tbl.push(lines[i])
        while (i + 1 < lines.length && lines[i + 1].trim().startsWith('|')) {
          i += 1
          tbl.push(lines[i])
          tHtml += `<tr>` + cells(lines[i]).map((c) => `<td>${mdInline(c)}</td>`).join('') + '</tr>'
        }
        tHtml += '</tbody></table>'
        html += `<div class="md-table"${mdAttr(tbl.join('\n'))}>${tHtml}</div>`
        continue
      }
      para.push(mdInline(t)); paraRaw.push(t)
    }
    flushPara(); closeCode(false); closeList()
    return html
  }

  // data-md 复制（消息复制按钮用）
  const COPY_PARA_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'DIV', 'TABLE'])
  const COPY_LINE_TAGS = new Set(['LI', 'TR', 'UL', 'OL', 'HR'])
  function copyTextOf(node) {
    let out = ''
    const walk = (n) => {
      if (n.nodeType === 3) { out += n.nodeValue; return }
      if (n.nodeType === 11) { n.childNodes.forEach(walk); return }
      if (n.nodeType !== 1) return
      if (n.classList && (n.classList.contains('katex') || n.classList.contains('katex-display'))) {
        const ann = n.querySelector('annotation[encoding="application/x-tex"]')
        const tex = ann && ann.textContent
        if (tex) {
          const d = n.classList.contains('katex-display') ? '$$' : '$'
          out += d + tex + d
          return
        }
      }
      if (n.tagName === 'BR') { out += '\n'; return }
      const sep = COPY_PARA_TAGS.has(n.tagName) ? '\n\n' : (COPY_LINE_TAGS.has(n.tagName) ? '\n' : '')
      if (sep && out && !out.endsWith('\n')) out += sep
      n.childNodes.forEach(walk)
      if (sep && out && !out.endsWith('\n')) out += sep
    }
    walk(node)
    return out
  }
  function topDataMd(root) {
    return Array.from(root.querySelectorAll('[data-md]')).filter((el) => el.closest('[data-md]') === el)
  }
  function joinMdBlocks(els, pick) {
    const parts = []
    els.forEach((el) => { const piece = pick(el); if (piece) parts.push({ el, piece }) })
    let out = ''
    for (let i = 0; i < parts.length; i++) {
      if (i) out += (parts[i].el.tagName === 'LI' && parts[i - 1].el.tagName === 'LI') ? '\n' : '\n\n'
      out += parts[i].piece
    }
    return out
  }
  function messageMd(root) {
    return root ? joinMdBlocks(topDataMd(root), (el) => el.dataset.md).trim() : ''
  }

  // ---------- 图标 ----------
  const THINK_ICON = '<svg viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7.06431 5.93342C7.68763 5.93342 8.19307 6.43904 8.19322 7.06233C8.19322 7.68573 7.68772 8.19123 7.06431 8.19123C6.44099 8.19113 5.9354 7.68567 5.9354 7.06233C5.93555 6.43911 6.44108 5.93353 7.06431 5.93342Z" fill="currentColor"/><path fill-rule="evenodd" clip-rule="evenodd" d="M8.6815 0.963693C10.1169 0.447019 11.6266 0.374829 12.5633 1.31135C13.5 2.24805 13.4277 3.75776 12.911 5.19319C12.7126 5.74431 12.4386 6.31796 12.0965 6.89729C12.4969 7.54638 12.8141 8.19018 13.036 8.80647C13.5527 10.2419 13.6251 11.7516 12.6883 12.6883C11.7516 13.625 10.242 13.5527 8.8065 13.036C8.19022 12.8141 7.54641 12.4969 6.89732 12.0965C6.31797 12.4386 5.74435 12.7125 5.19322 12.911C3.75777 13.4276 2.2481 13.5 1.31138 12.5633C0.374859 11.6266 0.447049 10.1168 0.963724 8.68147C1.17185 8.10338 1.46321 7.50063 1.82896 6.8924C1.52182 6.35711 1.27235 5.82825 1.08872 5.31819C0.572068 3.88278 0.499714 2.37306 1.43638 1.43635C2.37308 0.499655 3.8828 0.572044 5.31822 1.08869C5.82828 1.27232 6.35715 1.5218 6.89243 1.82893C7.50066 1.46318 8.10341 1.17181 8.6815 0.963693ZM11.3573 8.01154C10.9083 8.62253 10.3901 9.22873 9.80943 9.8094C9.22877 10.3901 8.62255 10.9083 8.01158 11.3572C8.4257 11.5841 8.8287 11.7688 9.21275 11.9071C10.5456 12.3868 11.4246 12.2547 11.8397 11.8397C12.2548 11.4246 12.3869 10.5456 11.9071 9.21272C11.7688 8.82866 11.5841 8.42568 11.3573 8.01154ZM2.56529 8.02912C2.37344 8.39322 2.21495 8.74796 2.09263 9.08772C1.61291 10.4204 1.74512 11.2995 2.16001 11.7147C2.57505 12.1297 3.45415 12.2618 4.78697 11.7821C5.11057 11.6656 5.44786 11.5164 5.7938 11.3367C5.249 10.9223 4.70922 10.4533 4.19029 9.9344C3.57578 9.31987 3.03169 8.67633 2.56529 8.02912ZM6.90708 3.2469C6.24065 3.70479 5.5646 4.26321 4.91392 4.91389C4.26325 5.56456 3.70482 6.24063 3.24693 6.90705C3.72674 7.63325 4.32777 8.37459 5.03892 9.08576C5.64943 9.69627 6.28183 10.2265 6.90806 10.6678C7.59368 10.2025 8.2908 9.63076 8.96079 8.96076C9.6308 8.29075 10.2025 7.59366 10.6678 6.90803C10.2265 6.2818 9.69631 5.6494 9.08579 5.03889C8.37462 4.32773 7.63328 3.72672 6.90708 3.2469ZM11.7147 2.15998C11.2996 1.74509 10.4204 1.61288 9.08775 2.0926C8.74835 2.21479 8.39382 2.37271 8.03013 2.56428C8.67728 3.03065 9.31995 3.5758 9.93443 4.19026C10.4534 4.7092 10.9223 5.24896 11.3368 5.79377C11.5164 5.44785 11.6656 5.11052 11.7821 4.78694C12.2618 3.45416 12.1297 2.57502 11.7147 2.15998ZM4.91197 2.2176C3.57922 1.73788 2.70004 1.86995 2.28501 2.28498C1.87001 2.70003 1.73791 3.5792 2.21763 4.91194C2.31709 5.18822 2.44112 5.47427 2.58677 5.7674C3.01931 5.1887 3.51474 4.6158 4.06529 4.06526C4.61584 3.5147 5.18872 3.01928 5.76743 2.58674C5.47431 2.4411 5.18824 2.31706 4.91197 2.2176Z" fill="currentColor"/></svg>'
  const THINK_CHEV = '<svg viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M11.8486 5.5L11.4238 5.92383L8.69727 8.65137C8.44157 8.90706 8.21562 9.13382 8.01172 9.29785C7.79912 9.46883 7.55595 9.61756 7.25 9.66602C7.08435 9.69222 6.91565 9.69222 6.75 9.66602C6.44405 9.61756 6.20088 9.46883 5.98828 9.29785C5.78438 9.13382 5.55843 8.90706 5.30273 8.65137L2.57617 5.92383L2.15137 5.5L3 4.65137L3.42383 5.07617L6.15137 7.80273C6.42595 8.07732 6.59876 8.24849 6.74023 8.3623C6.87291 8.46904 6.92272 8.47813 6.9375 8.48047C6.97895 8.48703 7.02105 8.48703 7.0625 8.48047C7.07728 8.47813 7.12709 8.46904 7.25977 8.3623C7.40124 8.24849 7.57405 8.07732 7.84863 7.80273L10.5762 5.07617L11 4.65137L11.8486 5.5Z" fill="currentColor"/></svg>'
  const CHEV = '<svg viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M5.5 2.15137L5.92383 2.57617L8.65137 5.30273C8.90706 5.55843 9.13382 5.78438 9.29785 5.98828C9.46883 6.20088 9.61756 6.44405 9.66602 6.75C9.69222 6.91565 9.69222 7.08435 9.66602 7.25C9.61756 7.55595 9.46883 7.79912 9.29785 8.01172C9.13382 8.21561 8.90706 8.44157 8.65137 8.69727L5.92383 11.4238L5.5 11.8486L4.65137 11L5.07617 10.5762L7.80273 7.84863C8.07732 7.57405 8.24849 7.40124 8.3623 7.25977C8.46904 7.12709 8.47813 7.07728 8.48047 7.0625C8.48703 7.02105 8.48703 6.97895 8.48047 6.9375C8.47813 6.92272 8.46904 6.87291 8.3623 6.74023C8.24848 6.59876 8.07732 6.42595 7.80273 6.15137L5.07617 3.42383L4.65137 3L5.5 2.15137Z" fill="currentColor"/></svg>'
  const ICON_BROWSE = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M11.2426 4.80473V6.10551H4.75819V4.80473H11.2426Z" fill="currentColor"/><path d="M9.40858 7.84478V9.14557H4.75819V7.84478H9.40858Z" fill="currentColor"/><path d="M9.23438 0.546389C10.1941 0.546389 10.9683 0.544914 11.5859 0.611819C12.2161 0.680096 12.7634 0.825745 13.2393 1.17139C13.5172 1.3733 13.7619 1.61812 13.9639 1.896C14.3096 2.37183 14.4551 2.91922 14.5234 3.54932C14.5903 4.16686 14.5889 4.94133 14.5889 5.90088V10.0981C14.5889 11.0576 14.5903 11.8321 14.5234 12.4497C14.4552 13.0798 14.3094 13.6272 13.9639 14.103C13.7619 14.381 13.5172 14.6257 13.2393 14.8276C12.7633 15.1734 12.2163 15.3189 11.5859 15.3872C10.9683 15.4541 10.1942 15.4536 9.23438 15.4536H6.76563C5.80591 15.4536 5.03168 15.4541 4.41407 15.3872C3.78385 15.3189 3.23665 15.1734 2.76074 14.8276C2.48291 14.6257 2.23802 14.3809 2.03614 14.103C1.69066 13.6272 1.54483 13.0798 1.47657 12.4497C1.40973 11.8321 1.41114 11.0576 1.41114 10.0981V5.90088C1.41113 4.94132 1.40966 4.16686 1.47657 3.54932C1.54488 2.91921 1.69042 2.37184 2.03614 1.896C2.2381 1.61807 2.4828 1.37333 2.76074 1.17139C3.23665 0.825682 3.78386 0.680109 4.41407 0.611819C5.03168 0.544905 5.80591 0.546389 6.76563 0.546389H9.23438ZM6.76563 1.896C5.77586 1.896 5.0876 1.89738 4.55957 1.95459C4.0443 2.01043 3.76214 2.11349 3.55469 2.26416C3.39135 2.38284 3.24761 2.52662 3.12891 2.68994C2.97821 2.89736 2.8752 3.17967 2.81934 3.69483C2.76214 4.22279 2.76075 4.91131 2.76074 5.90088V10.0981C2.76074 11.0876 2.76221 11.7762 2.81934 12.3042C2.87516 12.8194 2.97829 13.1026 3.12891 13.3101C3.24754 13.4733 3.39147 13.6172 3.55469 13.7358C3.76213 13.8865 4.04438 13.9896 4.55957 14.0454C5.0876 14.1026 5.77586 14.103 6.76563 14.103H9.23438C10.2242 14.103 10.9124 14.1026 11.4404 14.0454C11.9556 13.9896 12.2379 13.8865 12.4453 13.7358C12.6086 13.6172 12.7525 13.4733 12.8711 13.3101C13.0217 13.1026 13.1248 12.8195 13.1807 12.3042C13.2378 11.7762 13.2393 11.0876 13.2393 10.0981V5.90088C13.2393 4.91131 13.2379 4.22279 13.1807 3.69483C13.1248 3.17969 13.0218 2.89736 12.8711 2.68994C12.7524 2.52667 12.6086 2.38281 12.4453 2.26416C12.2379 2.11355 11.9556 2.01041 11.4404 1.95459C10.9124 1.8974 10.2241 1.896 9.23438 1.896H6.76563Z" fill="currentColor"/></svg>'
  const ICON_EDIT = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M9.94076 1.34942C10.7047 0.90231 11.6503 0.902415 12.4143 1.34942C12.7061 1.52015 12.9688 1.79118 13.3104 2.13284C13.6521 2.47448 13.9231 2.73721 14.0939 3.02894C14.5408 3.79294 14.5409 4.73856 14.0939 5.50251C13.9231 5.79415 13.652 6.05704 13.3104 6.39861L6.65932 13.0497C6.28068 13.4284 6.00695 13.7108 5.66543 13.9097C5.32391 14.1085 4.94315 14.2074 4.42705 14.3498L3.24394 14.6761C2.77527 14.8054 2.34538 14.9262 2.00131 14.9684C1.65196 15.0112 1.17964 15.0013 0.810764 14.6325C0.441921 14.2637 0.432107 13.7913 0.47486 13.442C0.517035 13.0979 0.6379 12.668 0.767181 12.1993L1.09352 11.0162C1.23588 10.5001 1.33481 10.1193 1.5336 9.77784C1.7325 9.43632 2.0149 9.1626 2.39355 8.78395L9.04466 2.13284C9.38625 1.79126 9.64911 1.52016 9.94076 1.34942ZM15.5427 14.8398H7.55223L8.96707 13.425H15.5427V14.8398ZM3.39382 9.78422C2.965 10.213 2.84244 10.3436 2.75709 10.49C2.67183 10.6366 2.61862 10.8079 2.45733 11.3925L2.13099 12.5756C2.00183 13.0439 1.92194 13.3419 1.88863 13.5536C2.10041 13.5204 2.39872 13.4416 2.86764 13.3123L4.05075 12.9859C4.63544 12.8246 4.80669 12.7715 4.95323 12.6862C5.09968 12.6008 5.23022 12.4783 5.65905 12.0494L10.721 6.98644L8.45577 4.72121L3.39382 9.78422ZM11.7 2.57079C11.3774 2.38198 10.9777 2.38198 10.6551 2.57079C10.5602 2.62647 10.4487 2.72931 10.0449 3.13311L9.45604 3.72094L11.7213 5.98617L12.3102 5.39833C12.7139 4.99457 12.8168 4.88307 12.8725 4.78818C13.0613 4.46561 13.0612 4.06585 12.8725 3.74326C12.8169 3.64827 12.7146 3.53752 12.3102 3.13311C11.9057 2.72863 11.795 2.6264 11.7 2.57079Z" fill="currentColor"/></svg>'
  const ICON_SEARCH = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M11.894845 6.647401C11.894845 3.725463 9.534486 1.356779 6.623219 1.35657C3.711786 1.35657 1.351635 3.725338 1.351635 6.647401C1.351843 9.569296 3.711911 11.938273 6.623219 11.938273C9.534361 11.938064 11.894637 9.569171 11.894845 6.647401ZM13.245462 6.647401C13.245254 10.317935 10.280401 13.293613 6.623219 13.293821C2.965871 13.293821 0.000204 10.31806 0 6.647401C0 2.976574 2.965746 0 6.623219 0C10.280526 0.000205 13.245462 2.9767 13.245462 6.647401Z" fill="currentColor"/><path d="M16.000417 15.041079L15.044449 16.000433L11.530434 12.473588L12.486298 11.514234L16.000417 15.041079Z" fill="currentColor"/></svg>'
  const ICON_API = '<svg viewBox="0 0 14 14" fill="none" aria-hidden="true"><path transform="translate(0.6689 1.073)" d="M11.4818 5.57813C11.4818 4.45301 11.4807 3.66237 11.4075 3.05908C11.3359 2.46953 11.2024 2.13852 10.9939 1.89441C10.9247 1.81341 10.8493 1.73801 10.7683 1.66882C10.5242 1.46033 10.1932 1.32686 9.60364 1.25525C9.00034 1.18198 8.20974 1.18091 7.0846 1.18091L5.57813 1.18091C4.45301 1.18091 3.66238 1.18198 3.05908 1.25525C2.46953 1.32686 2.13852 1.46033 1.89441 1.66882C1.81341 1.73801 1.73801 1.81341 1.66882 1.89441C1.46033 2.13852 1.32686 2.46953 1.25525 3.05908C1.18198 3.66238 1.18091 4.45301 1.18091 5.57813L1.18091 6.2771C1.18091 7.40218 1.18197 8.19288 1.25525 8.79614C1.32687 9.38553 1.46036 9.71674 1.66882 9.96082C1.73797 10.0417 1.81347 10.1173 1.89441 10.1864C2.13851 10.3948 2.46965 10.5275 3.05908 10.5991C3.66238 10.6724 4.45298 10.6735 5.57813 10.6735L7.0846 10.6735C8.20977 10.6735 9.00033 10.6724 9.60364 10.5991C10.1931 10.5275 10.5242 10.3948 10.7683 10.1864C10.8493 10.1173 10.9247 10.0417 10.9939 9.96082C11.2024 9.71674 11.3358 9.38553 11.4075 8.79614C11.4808 8.19288 11.4818 7.40218 11.4818 6.2771L11.4818 5.57813ZM12.6627 6.2771C12.6627 7.37222 12.6637 8.247 12.5798 8.93799C12.4942 9.64284 12.3133 10.2359 11.8928 10.7282C11.7834 10.8562 11.6637 10.9751 11.5356 11.0845C11.0434 11.5049 10.4511 11.6867 9.74634 11.7723C9.05525 11.8563 8.17999 11.8552 7.0846 11.8552L5.57813 11.8552C4.48273 11.8552 3.60747 11.8563 2.91638 11.7723C2.21157 11.6867 1.61933 11.5049 1.12708 11.0845C0.99901 10.9751 0.879281 10.8562 0.769898 10.7282C0.349454 10.2359 0.168506 9.64284 0.0828864 8.93799C-0.00101964 8.247 4.88512e-07 7.37222 6.47206e-07 6.2771L6.47206e-07 5.57813C6.47206e-07 4.48273 -0.00106163 3.60747 0.0828864 2.91638C0.168502 2.21168 0.349594 1.61928 0.769898 1.12708C0.879302 0.998981 0.998981 0.879302 1.12708 0.769898C1.61928 0.349594 2.21168 0.168502 2.91638 0.0828864C3.60747 -0.00106163 4.48273 6.47206e-07 5.57813 6.47206e-07L7.0846 6.47206e-07C8.17999 6.47206e-07 9.05525 -0.00106163 9.74634 0.0828864C10.451 0.168505 11.0434 0.349587 11.5356 0.769898C11.6637 0.879302 11.7834 0.998981 11.8928 1.12708C12.3131 1.61928 12.4942 2.21169 12.5798 2.91638C12.6638 3.60747 12.6627 4.48273 12.6627 5.57813L12.6627 6.2771Z" fill="currentColor"/><path transform="translate(0.6689 1.073)" d="M6.02607 5.50955L6.44306 5.9274L3.84284 8.52762L3.425 8.11063L3.00715 7.69278L4.77253 5.9274L3.00715 4.16202L3.84284 3.32633L6.02607 5.50955Z" fill="currentColor"/><path transform="translate(0.6689 1.073)" d="M9.23789 7.35397L9.23789 8.53488L6.96238 8.53488L6.96238 7.35397L9.23789 7.35397Z" fill="currentColor"/></svg>'
  const ICON_GLOBE = '<svg viewBox="0 0 14 14" fill="none" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="M7.00018 0.353516C10.6708 0.353535 13.6468 3.32958 13.6469 7.00018C13.6468 10.6708 10.6708 13.6468 7.00018 13.6469C3.32957 13.6468 0.353535 10.6708 0.353516 7.00018C0.353535 3.32957 3.32957 0.353531 7.00018 0.353516ZM5.44643 7.59661C5.49463 8.97506 5.70762 10.191 6.02136 11.0793C6.20141 11.5891 6.40328 11.9585 6.59898 12.1889C6.79501 12.4196 6.93213 12.454 7.00018 12.454C7.06822 12.454 7.20533 12.4197 7.40138 12.1889C7.59708 11.9585 7.79895 11.589 7.979 11.0793C8.29274 10.191 8.50574 8.97506 8.55394 7.59661H5.44643ZM1.57861 7.59661C1.80785 9.70467 3.2386 11.4509 5.1715 12.1388C5.07135 11.9317 4.97972 11.7098 4.89746 11.477C4.53084 10.4391 4.30224 9.0828 4.25357 7.59661H1.57861ZM9.74679 7.59661C9.69813 9.0828 9.46952 10.4391 9.1029 11.477C9.0206 11.7099 8.92818 11.9316 8.82797 12.1388C10.7613 11.4511 12.1925 9.70496 12.4218 7.59661H9.74679ZM5.1706 1.8616C3.23814 2.54963 1.80876 4.29604 1.5795 6.40376H4.25357C4.30224 4.91756 4.53083 3.56129 4.89746 2.5234C4.97968 2.29066 5.07051 2.0686 5.1706 1.8616ZM7.00018 1.54637C6.93213 1.54638 6.79503 1.5807 6.59898 1.81145C6.40332 2.04177 6.20139 2.41058 6.02136 2.92012C5.70754 3.80851 5.49461 5.02499 5.44643 6.40376H8.55394C8.50575 5.025 8.29282 3.80851 7.979 2.92012C7.79898 2.41059 7.59705 2.04177 7.40138 1.81145C7.20531 1.58067 7.06823 1.54637 7.00018 1.54637ZM8.82887 1.8616C8.92902 2.0687 9.02064 2.29053 9.1029 2.5234C9.46953 3.56129 9.69812 4.91756 9.74679 6.40376H12.4209C12.1916 4.29575 10.7618 2.54943 8.82887 1.8616Z" fill="currentColor"/></svg>'
  const ICON_CHECKLIST = '<svg viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M13.3277 9.69629V10.976H7.28086V9.69629H13.3277Z" fill="currentColor"/><path d="M13.3277 2.97256V4.25225H7.28086V2.97256H13.3277Z" fill="currentColor"/><path d="M4.64512 10.336C4.64505 9.62755 4.07081 9.05322 3.3623 9.05322C2.65386 9.05329 2.07956 9.62951 2.07949 10.338C2.07949 11.0445 2.65382 11.6188 3.3623 11.6188C4.07085 11.6188 4.64512 11.0446 4.64512 10.336ZM5.92559 10.336C5.92559 11.7515 4.77777 12.8993 3.3623 12.8993C1.94689 12.8993 0.799805 11.7515 0.799805 10.336C0.799871 8.92066 1.94693 7.7736 3.3623 7.77354C4.77773 7.77354 5.92552 8.92062 5.92559 10.336Z" fill="currentColor"/><path d="M4.64531 3.6123C4.6453 2.90382 4.07098 2.32949 3.3625 2.32949C2.65403 2.32951 2.0797 2.90383 2.07969 3.6123C2.07969 4.32079 2.65402 4.8951 3.3625 4.89512C4.07099 4.89512 4.64531 4.3208 4.64531 3.6123ZM5.925 3.6123C5.925 5.02772 4.77792 6.1748 3.3625 6.1748C1.9471 6.17479 0.8 5.02771 0.8 3.6123C0.800013 2.19691 1.9471 1.04982 3.3625 1.0498C4.77791 1.0498 5.92499 2.1969 5.925 3.6123Z" fill="currentColor"/></svg>'
  const ICON_SKILL = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M12.5113 15.4067C12.4395 15.6249 12.1308 15.6249 12.059 15.4067L11.643 14.1416C11.454 13.567 11.0033 13.1164 10.4288 12.9274L9.16369 12.5113C8.94544 12.4395 8.94544 12.1308 9.16369 12.059L10.4288 11.643C11.0033 11.454 11.454 11.0033 11.643 10.4288L12.059 9.16369C12.1308 8.94544 12.4395 8.94544 12.5113 9.16369L12.9274 10.4288C13.1164 11.0033 13.567 11.454 14.1416 11.643L15.4067 12.059C15.6249 12.1308 15.6249 12.4395 15.4067 12.5113L14.1416 12.9274C13.567 13.1164 13.1164 13.567 12.9274 14.1416L12.5113 15.4067Z" fill="currentColor"/><path d="M9.02246 0.546878C9.9822 0.546878 10.7564 0.545403 11.374 0.612307C12.0042 0.680586 12.5515 0.826244 13.0273 1.17188C13.3052 1.37376 13.5501 1.61868 13.752 1.89649C14.0975 2.37225 14.2432 2.91984 14.3115 3.54981C14.3784 4.16727 14.377 4.94206 14.377 5.90137V8.51367C13.9611 8.29533 13.5071 8.13985 13.0273 8.06055V5.90137C13.0273 4.9121 13.0259 4.22322 12.9688 3.69532C12.9129 3.18044 12.8098 2.89782 12.6592 2.69043C12.5406 2.52724 12.3966 2.38326 12.2334 2.26465C12.026 2.11404 11.7437 2.0109 11.2285 1.95508C10.7005 1.89789 10.0122 1.89649 9.02246 1.89649H6.55371C5.56395 1.89649 4.87569 1.89787 4.34766 1.95508C3.83242 2.01092 3.55022 2.11398 3.34278 2.26465C3.17953 2.38329 3.03564 2.52719 2.91699 2.69043C2.76642 2.89782 2.66325 3.18042 2.60742 3.69532C2.55027 4.22322 2.54883 4.9121 2.54883 5.90137V10.0986C2.54883 11.0878 2.55031 11.7768 2.60742 12.3047C2.66326 12.8196 2.76642 13.1032 2.91699 13.3105C3.03558 13.4736 3.17966 13.6178 3.34278 13.7363C3.5502 13.8869 3.83265 13.9901 4.34766 14.0459C4.87568 14.1031 5.56398 14.1035 6.55371 14.1035H8.08399C8.27443 14.6025 8.55077 15.0585 8.89551 15.4541H6.55371C5.59402 15.4541 4.81976 15.4546 4.20215 15.3877C3.57204 15.3194 3.02468 15.1738 2.54883 14.8281C2.27111 14.6263 2.02606 14.3813 1.82422 14.1035C1.47883 13.6278 1.33293 13.08 1.26465 12.4502C1.19783 11.8327 1.19922 11.0579 1.19922 10.0986V5.90137C1.19922 4.94206 1.1978 4.16727 1.26465 3.54981C1.33295 2.91984 1.47867 2.37225 1.82422 1.89649C2.02613 1.61864 2.27098 1.37379 2.54883 1.17188C3.02472 0.826181 3.57197 0.6806 4.20215 0.612307C4.81976 0.545393 5.594 0.546877 6.55371 0.546878H9.02246ZM9.19629 9.14649H4.5459V7.84571H9.19629V9.14649ZM11.0303 6.10645H4.5459V4.80567H11.0303V6.10645Z" fill="currentColor"/></svg>'
  const ICON_SPARKLE = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6.1 3.1Q6.6 7.8 11.3 8.3Q6.6 8.8 6.1 13.5Q5.6 8.8 0.9 8.3Q5.6 7.8 6.1 3.1Z" fill="currentColor"/><path d="M11.9 1Q12.2 3.7 14.9 4Q12.2 4.3 11.9 7Q11.6 4.3 8.9 4Q11.6 3.7 11.9 1Z" fill="currentColor"/><path d="M12.5 9.4Q12.7 11.4 14.7 11.6Q12.7 11.8 12.5 13.8Q12.3 11.8 10.3 11.6Q12.3 11.4 12.5 9.4Z" fill="currentColor"/></svg>'
  const TOOL_ICONS = {
    Read: ICON_BROWSE, Edit: ICON_EDIT, Write: ICON_EDIT, NotebookEdit: ICON_EDIT,
    Grep: ICON_SEARCH, Glob: ICON_SEARCH, Bash: ICON_API,
    WebFetch: ICON_BROWSE, WebSearch: ICON_GLOBE,
    TaskCreate: ICON_CHECKLIST, TaskUpdate: ICON_CHECKLIST, TaskGet: ICON_CHECKLIST, TodoWrite: ICON_CHECKLIST,
    Skill: ICON_SKILL,
  }
  function toolIcon(name) { return TOOL_ICONS[name] || ICON_SPARKLE }

  // ---------- 复制 / 用量 ----------
  const ICON_COPY = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6.14929 4.02032C7.11197 4.02032 7.87983 4.02016 8.49597 4.07598C9.12128 4.13269 9.65792 4.25188 10.1415 4.53106C10.7202 4.8653 11.2008 5.3459 11.535 5.92462C11.8142 6.40818 11.9334 6.94481 11.9901 7.57012C12.0459 8.18625 12.0458 8.95419 12.0458 9.9168C12.0458 10.8795 12.0459 11.6473 11.9901 12.2635C11.9334 12.8888 11.8142 13.4254 11.535 13.909C11.2008 14.4877 10.7202 14.9683 10.1415 15.3025C9.65792 15.5817 9.12128 15.7009 8.49597 15.7576C7.87984 15.8134 7.11196 15.8133 6.14929 15.8133C5.18667 15.8133 4.41874 15.8134 3.80261 15.7576C3.1773 15.7009 2.64067 15.5817 2.1571 15.3025C1.5784 14.9683 1.09778 14.4877 0.76355 13.909C0.484366 13.4254 0.365184 12.8888 0.308472 12.2635C0.252649 11.6473 0.252808 10.8795 0.252808 9.9168C0.252808 8.95418 0.252664 8.18625 0.308472 7.57012C0.365184 6.94481 0.484366 6.40818 0.76355 5.92462C1.09777 5.34589 1.57839 4.86529 2.1571 4.53106C2.64067 4.25188 3.38261 4.13269 3.80261 4.07598C4.41874 4.02017 5.18666 4.02032 6.14929 4.02032ZM6.14929 5.37774C5.16181 5.37774 4.46634 5.37761 3.92566 5.42657C3.39434 5.47472 3.07859 5.56574 2.83582 5.70587C2.4632 5.92106 2.15354 6.2307 1.93835 6.60333C1.79823 6.8461 1.70721 7.16185 1.65906 7.69317C1.6101 8.23385 1.61023 8.92933 1.61023 9.9168C1.61023 10.9043 1.61009 11.5998 1.65906 12.1404C1.70721 12.6717 1.79823 12.9875 1.93835 13.2303C2.15356 13.6029 2.46321 13.9126 2.83582 14.1277C3.07859 14.2679 3.39434 14.3589 3.92566 14.407C4.46634 14.456 5.16182 14.4559 6.14929 14.4559C7.13682 14.4559 7.83224 14.456 8.37292 14.407C8.90425 14.3589 9.21999 14.2679 9.46277 14.1277C9.83535 13.9126 10.145 13.6029 10.3602 13.2303C10.5004 12.9875 10.5914 12.6717 10.6395 12.1404C10.6885 11.5998 10.6884 10.9043 10.6884 9.9168C10.6884 8.92934 10.6885 8.23384 10.6395 7.69317C10.5914 7.16185 10.5004 6.8461 10.3602 6.60333C10.1451 6.23071 9.83536 5.92107 9.46277 5.70587C9.21999 5.56574 8.90424 5.47472 8.37292 5.42657C7.83224 5.3776 7.13682 5.37774 6.14929 5.37774ZM9.80164 0.367975C10.7638 0.367975 11.5314 0.36788 12.1473 0.423639C12.7726 0.480307 13.3093 0.598759 13.7928 0.877741C14.3717 1.21192 14.8521 1.69355 15.1864 2.27227C15.4655 2.75574 15.5857 3.29164 15.6425 3.9168C15.6983 4.53301 15.6971 5.3016 15.6971 6.26446V7.82989C15.6971 8.29264 15.6989 8.58993 15.6649 8.84844C15.4668 10.3525 14.401 11.5738 12.9833 11.9988V10.5467C13.6973 10.1903 14.2105 9.49662 14.3192 8.67169C14.3387 8.52347 14.3407 8.3358 14.3407 7.82989V6.26446C14.3407 5.27706 14.3398 4.58149 14.2909 4.04083C14.2428 3.50968 14.1526 3.19372 14.0126 2.95098C13.7974 2.57849 13.4876 2.26869 13.1151 2.05352C12.8724 1.91347 12.5564 1.82237 12.0253 1.77423C11.4847 1.72528 10.7888 1.7254 9.80164 1.7254H7.71472C6.7562 1.72558 5.92665 2.27697 5.52332 3.07891H4.07019C4.54221 1.51132 5.9932 0.368186 7.71472 0.367975H9.80164Z" fill="currentColor"/></svg>'
  const ICON_USAGE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true"><ellipse cx="8" cy="3.6" rx="5.1" ry="1.9"/><path d="M2.9 3.6v8.8c0 1.05 2.28 1.9 5.1 1.9s5.1-.85 5.1-1.9V3.6"/><path d="M2.9 8c0 1.05 2.28 1.9 5.1 1.9s5.1-.85 5.1-1.9"/></svg>'
  function fmtUsage(n) {
    const v = Number(n)
    if (!(v > 0)) return ''
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M'
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K'
    return String(v)
  }
  function fmtClock(ts) {
    const n = Number(ts)
    if (!(n > 0)) return ''
    const d = new Date(n)
    if (Number.isNaN(d.getTime())) return ''
    return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 ${d.getHours()} : ${d.getMinutes()}`
  }
  function fmtTok(n) {
    const v = Number(n)
    return Number.isFinite(v) && v > 0 ? v.toLocaleString('en-US') : '0'
  }
  function usageButtonHtml(usage, model) {
    const d = usage || {}
    const input = Number(d.input) || 0
    const cacheRead = Number(d.cacheRead) || 0
    const cacheWrite = Number(d.cacheWrite) || 0
    const output = Number(d.output) || 0
    const total = input + cacheRead + cacheWrite + output
    const denom = input + cacheRead + cacheWrite
    const hit = denom > 0 ? (cacheRead / denom) * 100 : 0
    const rows = [
      ['提供方 / 模型', model || '—'],
      ['缓存命中', hit.toFixed(1) + '%'],
      ['未缓存输入', fmtTok(input) + ' tok'],
      ['缓存读取', fmtTok(cacheRead) + ' tok'],
      ['缓存写入', fmtTok(cacheWrite) + ' tok'],
      ['输出', fmtTok(output) + ' tok'],
    ]
      .map(([k, v]) => `<div class="up-row"><span class="up-k">${k}</span><span class="up-v">${esc(v)}</span></div>`)
      .join('')
    return (
      `<span class="usage-wrap">` +
      `<button class="msg-usage" type="button" aria-expanded="false" title="本轮用量明细">${ICON_USAGE}<span class="mu-txt">用量 ${fmtUsage(total)} tok</span></button>` +
      `<div class="usage-pop" hidden><div class="up-head"><span class="up-title">${ICON_USAGE}本轮用量</span><span class="up-total">${fmtTok(total)} tok</span></div><div class="up-rows">${rows}</div></div>` +
      `</span>`
    )
  }
  async function writeClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try { await navigator.clipboard.writeText(text); return true } catch { return false }
    }
    const exec = typeof document.execCommand === 'function' ? document.execCommand.bind(document) : undefined
    if (!exec) return false
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.left = '-9999px'
    document.body.appendChild(el)
    el.select()
    try { return exec('copy') } catch { return false } finally { el.remove() }
  }

  // ---------- 工具行 ----------
  const TOOL_NAMES = {
    Read: '阅读', Edit: '编辑', Write: '写入', Grep: '搜索', Glob: '查找文件',
    Bash: '运行命令', WebFetch: '抓取网页', WebSearch: '搜索网页',
    NotebookEdit: '编辑笔记', TaskCreate: '创建任务', TaskUpdate: '更新任务',
    TaskGet: '查询任务', Agent: '委派 Agent', Skill: '调用技能', TodoWrite: '更新待办',
    AskUserQuestion: '提问',
  }
  function mcpShortName(name) {
    const parts = name.split('__')
    if (parts[0] !== 'mcp' || !parts[1]) return null
    return parts.slice(2).join('__') || parts[1]
  }
  function toolMeta(block) {
    const name = block.name || 'tool'
    const zh = TOOL_NAMES[name] || mcpShortName(name) || name
    const inp = block.input && typeof block.input === 'object' ? block.input : null
    const detail = inp ? (inp.file_path || inp.filePath || inp.query || inp.pattern || inp.command || inp.toolName || inp.path || '') : ''
    return { name, zh, detail: typeof detail === 'string' && detail ? String(detail).slice(0, 120) : '' }
  }
  const TOOL_ARG_CLIP = 300
  const TOOL_OUT_PREVIEW_CLIP = 600
  const TOOL_JSON_CLIP = 8000
  const TOOL_RESULT_CLIP = 20000
  function clipText(s, max) {
    const t = s == null ? '' : String(s)
    return t.length > max ? t.slice(0, max) + `\n…（已截断，原长 ${t.length} 字）` : t
  }
  function argValue(v) {
    if (typeof v === 'string') return v
    try { return JSON.stringify(v) } catch { return String(v) }
  }
  function toolStepHtml(block, result, running) {
    const t = toolMeta(block)
    const inp = block.input && typeof block.input === 'object' && !Array.isArray(block.input) ? block.input : null
    const argRows = inp
      ? Object.keys(inp).map((k) => `<div class="tool-arg"><span class="ta-k">${esc(k)}</span><span class="ta-v">${esc(clipText(argValue(inp[k]), TOOL_ARG_CLIP))}</span></div>`).join('')
      : ''
    const argsHtml = argRows || '<div class="tool-arg"><span class="ta-v">（无参数）</span></div>'
    const out = typeof result === 'string' ? result : ''
    const outPre = out
      ? `<pre class="tool-out-pre">${esc(clipText(out, TOOL_OUT_PREVIEW_CLIP))}</pre>`
      : (running ? '' : '<div class="tool-out-pre ta-empty">（无输出）</div>')
    const jsonText = block.input != null ? clipText(JSON.stringify(block.input, null, 2), TOOL_JSON_CLIP) : '（无参数）'
    const outFull = out ? clipText(out, TOOL_RESULT_CLIP) : (running ? '（运行中，尚无输出）' : '（无输出）')
    const ioHtml = `<details class="tool-io"><summary>输入与输出</summary><div class="tool-io-body"><div class="tool-io-h">输入</div><pre class="tool-pre">${esc(jsonText)}</pre><div class="tool-io-h">输出</div><pre class="tool-pre">${esc(outFull)}</pre></div></details>`
    const sum = `<summary class="tool-line${running ? ' tool-running' : ''}" data-name="${esc(t.name)}"><span class="t-ico">${toolIcon(t.name)}</span><span class="tl-text">${esc(t.zh)}${t.detail ? ' ' + esc(t.detail) : ''}</span></summary>`
    return `<details class="tool-step">${sum}<div class="tool-step-body"><div class="tool-args">${argsHtml}</div>${outPre}${ioHtml}</div></details>`
  }
  function toolLine(block, result) { return toolStepHtml(block, result, false) }
  function toolCurHtml(block) { return toolStepHtml(block, undefined, true) }
  function askLineHtml(answered) {
    return `<span class="tool-line" data-name="AskUserQuestion"><span class="t-ico">${toolIcon('AskUserQuestion')}</span>提问 ${answered ? '已回答' : '等待回答'}</span>`
  }
  const TOOL_VERB = {
    Read: '阅读了文件', Glob: '查找了文件', Grep: '搜索了代码',
    Bash: '运行了命令', WebFetch: '查看了网页', WebSearch: '搜索了网页',
    Edit: '编辑了文件', Write: '写入文件', NotebookEdit: '编辑了文件',
    Agent: '委派了子代理', Skill: '调用了技能', TodoWrite: '更新了待办',
    TaskCreate: '创建了任务', TaskUpdate: '更新了任务', TaskGet: '查询了任务',
    AskUserQuestion: '提出了问题',
  }
  function toolFoldLabel(tools) {
    const verbs = []
    for (const t of tools) {
      const v = TOOL_VERB[t.name] || t.zh || '调用了工具'
      if (!verbs.includes(v)) verbs.push(v)
    }
    const label = verbs.length <= 1 ? (verbs[0] || '调用了工具') : verbs.slice(0, -1).join('、') + '并' + verbs[verbs.length - 1]
    return `${label}（${tools.length}）`
  }
  function groupTools(items) {
    let html = ''
    let group = []
    const flush = () => {
      if (!group.length) return
      const rows = group.map((g) => g.html).join('')
      const running = group.some((g) => !g.done)
      html += `<details class="tool-fold"${running ? ' data-state="running"' : ''}><summary>${running ? '<span class="tf-dot"></span>' : ''}<span class="tf-label">${esc(toolFoldLabel(group))}</span></summary><div class="tool-fold-body">${rows}</div></details>`
      group = []
    }
    for (const it of items) {
      if (!it || !it.html) continue
      if (it.kind === 'tool') { group.push(it); continue }
      flush()
      html += it.html
    }
    flush()
    return html
  }

  // ---------- 消息辅助 ----------
  const CONTINUED_RE = /This session is being continued from a previous conversation/i
  function isContinuationMsg(m) {
    if (m.role !== 'system' && m.role !== 'user') return false
    return m.blocks.some((b) => b.kind === 'text' && (CONTINUED_RE.test(b.text) || b.text.includes('会话续接')))
  }
  function whoHtml(m) {
    const f = m && m.fromSession
    if (!f || !f.title) return ''
    return `<div class="who">来自 会话：${esc(String(f.title))}</div>`
  }
  function isRealUser(m) {
    if (m.role !== 'user') return false
    return m.blocks.some((b) => (b.kind === 'text' && b.text && b.text.trim()) || b.kind === 'image')
  }
  function isEndStop(sr) { return sr === 'end_turn' || sr === 'stop_sequence' }
  function userBodyHtml(m) {
    const ids = []
    for (const b of m.blocks) if (b.kind === 'image' && b.imageId) ids.push(b.imageId)
    let txt = m.blocks.filter((b) => b.kind === 'text').map((b) => b.text).join('')
    txt = txt.replace(/\s*\[Image #\d+\]/g, '')
    txt = txt.replace(/\s*\[文件:[^\]]*\]/g, '')
    txt = foldQuoteBodies(txt)
    const hasImg = m.blocks.some((b) => b.kind === 'image')
    return mdHtml(hasImg && !ids.length && !txt.trim() ? '[图片]' : txt)
  }
  function textImageIds(m) {
    const txt = m.blocks.filter((b) => b.kind === 'text').map((b) => b.text).join('')
    const out = []
    txt.replace(/\[Image #(\d+)\]/g, (_, n) => { out.push(Number(n)); return '' })
    return out
  }
  function userImgsHtml(m) {
    const ids = []
    for (const b of m.blocks) if (b.kind === 'image' && b.imageId) ids.push(b.imageId)
    if (!ids.length) ids.push(...textImageIds(m))
    if (!ids.length) return ''
    const qs = CTX.session ? '?sid=' + encodeURIComponent(CTX.session) : ''
    const imgs = ids.map((id) => `<img class="msg-img" loading="lazy" alt="图片" data-ph="[Image #${id}]" onerror="this.replaceWith(document.createTextNode(this.dataset.ph))" src="/gateway/file-cache/${encodeURIComponent(CTX.session || '')}/${id}${qs}">`).join('')
    return `<div class="msg-imgs">${imgs}</div>`
  }
  function fileCardsHtml(paths) {
    const cards = paths.map((p) => {
      const name = String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
      return `<span class="msg-file" role="button" data-path="${esc(p)}" title="${esc(p)}">${fileIcon(name)}<span class="mf-name">${esc(name)}</span></span>`
    }).join('')
    return `<div class="msg-files">${cards}</div>`
  }
  function userFilesHtml(m) {
    const txt = m.blocks.filter((b) => b.kind === 'text').map((b) => b.text).join('')
    const paths = []
    txt.replace(/\[文件:([^\]]+)\]/g, (_, p) => { paths.push(p.trim()); return '' })
    return paths.length ? fileCardsHtml(paths) : ''
  }
  function fmtDur(sec) {
    if (!(sec > 0)) return ''
    if (sec < 60) return sec + 's'
    const m = Math.floor(sec / 60)
    const s = sec % 60
    if (m < 60) return s ? m + 'm ' + s + 's' : m + 'm'
    const h = Math.floor(m / 60)
    return h + 'h ' + (m % 60) + 'm'
  }
  function processTextHtml(text) {
    return `<div class="done-think md-scope">${mdHtml(text)}</div>`
  }
  function thinkRowHtml(text) {
    const t = String(text || '')
    if (!t.trim()) return ''
    return `<details class="think-row" data-state="ok"><summary><span class="tr-leading" aria-hidden="true"><span class="tr-ico">${THINK_ICON}</span><span class="tr-chev">${THINK_CHEV}</span></span><span class="tr-title">思考</span></summary><div class="tr-body md-scope">${mdHtml(t)}</div></details>`
  }

  // ---------- 文件变更卡片 ----------
  function baseName(p) {
    const s = String(p || '').replace(/\\/g, '/')
    return s.split('/').pop() || s
  }
  function parseFileChange(text) {
    if (!text) return null
    const t = String(text).trim()
    const m = /\([+-](\d+)\s*[+-](\d+)\)\s*\.?\s*$/.exec(t)
    if (!m) return null
    let path = null
    const fm = /The file\s+(.+?)\s+has been updated/.exec(t)
    if (fm) path = fm[1]
    else {
      const cm = /File created successfully at:\s+(.+?)\s*\(/.exec(t)
      if (cm) path = cm[1]
    }
    if (!path) return null
    return { path: path.trim().replace(/[.。]+$/, ''), added: Number(m[1]), removed: Number(m[2]) }
  }
  function normalizeFileChange(fc) {
    if (!fc) return null
    if (fc.path != null) return { path: fc.path, added: fc.added || 0, removed: fc.removed || 0 }
    if (fc.filePath != null) return { path: fc.filePath, added: fc.added || 0, removed: fc.removed || 0 }
    return null
  }
  function mergeChanges(map, fc) {
    const prev = map.get(fc.path)
    map.set(fc.path, prev ? { added: prev.added + fc.added, removed: prev.removed + fc.removed } : { added: fc.added, removed: fc.removed })
  }
  function renderChangeCardHtml(changes, key) {
    if (!changes || !changes.size) return ''
    const files = []
    for (const [path, c] of changes) files.push({ path: baseName(path), abs: path, added: c.added, removed: c.removed })
    const inner = FW.changesCardHtml ? FW.changesCardHtml(files) : ''
    if (!inner) return ''
    return `<div class="msg change-card"${key != null ? ` data-m="${key}" data-t="c"` : ''}>${inner}</div>`
  }

  // ---------- 消息流切段 ----------
  function messagesHtml(messages, opts) {
    const o = opts || {}
    const running = !!o.running
    CTX.session = typeof o.session === 'string' ? o.session : ''
    let html = ''
    let seg = null
    let lastUserTs = 0
    for (const m of messages) if (isRealUser(m) && !m.injected && m.timestamp) lastUserTs = m.timestamp
    function weave(items, guides, s) {
      if (!guides || !guides.length) return items
      const out = items.slice()
      for (let gi = guides.length - 1; gi >= 0; gi--) {
        const g = guides[gi]
        const gbody = userBodyHtml(g.m)
        out.splice(Math.min(g.pos, out.length), 0, {
          kind: 'guide', gi,
          html: `<div class="msg user" data-m="${s.key}" data-t="g${gi}"${g.i != null ? ` data-g="${g.i}"` : ''}>${whoHtml(g.m)}${gbody ? `<div class="body md-scope">${gbody}</div>` : ''}${userImgsHtml(g.m)}${userFilesHtml(g.m)}</div>`,
        })
      }
      return out
    }
    function replyBubbleHtml(key, text, turnUsage, ts, model) {
      const clock = fmtClock(ts)
      const useBtn = turnUsage ? usageButtonHtml(turnUsage, model) : ''
      const meta = `${useBtn}${clock ? `<span class="msg-time">${clock}</span>` : ''}`
      return `<div class="msg assistant" data-m="${key}" data-t="a"><div class="body md-scope"><div class="blocks">${mdHtml(text)}</div><div class="msg-actions"><button class="msg-copy" title="复制" aria-label="复制">${ICON_COPY}</button>${meta}</div></div></div>`
    }
    function closeSeg(isFinal) {
      if (!seg) return
      const s = seg
      seg = null
      const processing = isFinal && running && !s.finished
      for (const t of s.texts) s.items[t.idx].html = processTextHtml(t.text)
      let segHtml = ''
      if (s.user) {
        const m = s.user
        const ubody = userBodyHtml(m)
        segHtml += `<div class="msg user" data-m="${s.key}" data-t="u">${whoHtml(m)}${ubody ? `<div class="body md-scope">${ubody}</div>` : ''}${userImgsHtml(m)}${userFilesHtml(m)}${ubody ? `<div class="msg-actions"><button class="msg-copy" title="复制" aria-label="复制">${ICON_COPY}</button></div>` : ''}</div>`
      }
      const woven = weave(s.items, s.guides, s)
      const foldItems = []
      const flowParts = []
      for (const it of woven) {
        if (it.kind === 'reply') flowParts.push({ html: it.html, type: 'a' })
        else foldItems.push(it)
      }
      const bodyHtml = groupTools(foldItems)
      if (bodyHtml || processing) {
        const t1 = (s.user && s.user.timestamp) || s.startTs || (isFinal ? lastUserTs : 0)
        const endTs = s.replyTs || s.lastTs
        const dur = !processing && t1 && endTs ? fmtDur(Math.round((endTs - t1) / 1000)) : ''
        const hasBody = flowParts.length > 0
        const stopped = !processing && !hasBody && s.finished !== 1
        const nTool = foldItems.reduce((n, it) => n + (it.kind === 'tool' ? 1 : 0), 0)
        const nAsk = foldItems.reduce((n, it) => n + (it.kind === 'ask' ? 1 : 0), 0)
        const cntParts = []
        if (nTool) cntParts.push(nTool + ' 次工具调用')
        if (nAsk) cntParts.push(nAsk + ' 次提问')
        const cnt = !processing && !stopped && cntParts.length ? `<span class="d-count">${cntParts.join(' · ')}</span>` : ''
        const stateHtml = processing
          ? '正在处理'
          : stopped
            ? '已停止'
            : `已处理${cnt}${dur ? `<span class="d-dur"> ${dur}</span>` : ''}`
        const openWhenIdle = !hasBody
        segHtml += `<details class="done-fold${processing ? ' done-live' : ''}" data-m="${s.key}" data-t="f"${processing || openWhenIdle ? ' open' : ''}${!processing && openWhenIdle ? ' data-nobody="1"' : ''}><summary><span class="d-chev">${CHEV}</span>${processing ? '<span class="df-dot"></span>' : ''}${stateHtml}</summary><div class="done-body">${bodyHtml}</div></details>`
      }
      for (const p of flowParts) segHtml += p.html
      if (s.changes && s.changes.size) segHtml += renderChangeCardHtml(s.changes, s.key)
      html += segHtml
    }

    for (let i = 0; i < messages.length; i++) {
      const m = messages[i]
      if (isContinuationMsg(m)) continue
      if (m.role === 'system') {
        closeSeg(false)
        const txt = m.blocks.filter((b) => b.kind === 'text').map((b) => b.text).join('\n').trim()
        html += `<div class="msg system" data-m="s${i}" data-t="s">${esc(txt || '系统消息')}</div>`
        continue
      }
      if (isRealUser(m)) {
        if (m.injected === true) {
          if (seg && !seg.finished) {
            if (!seg.guides) seg.guides = []
            seg.guides.push({ m, i, pos: seg.items.length })
            if (m.timestamp) seg.lastTs = m.timestamp
            continue
          }
          closeSeg(false)
          seg = { user: null, guides: [{ m, i, pos: 0 }], items: [], texts: [], lastTs: m.timestamp || null, startTs: m.timestamp || 0, key: i, lastTool: null, lastAsk: null, pendingTools: [], changes: new Map() }
          continue
        }
        closeSeg(false)
        seg = { user: m, guides: [], items: [], texts: [], lastTs: null, startTs: m.timestamp || 0, key: i, lastTool: null, lastAsk: null, pendingTools: [], changes: new Map() }
        continue
      }
      if (!seg) seg = { user: null, guides: [], items: [], texts: [], lastTs: null, startTs: m.timestamp || 0, key: i, lastTool: null, lastAsk: null, pendingTools: [], changes: new Map() }
      const hasText = m.blocks.some((b) => b.kind === 'text' && b.text && b.text.trim())
      const hasTool = m.blocks.some((b) => b.kind === 'tool_use')
      for (const b of m.blocks) {
        if (b.kind === 'thinking') seg.items.push({ kind: 'think', text: b.text, html: thinkRowHtml(b.text) })
        else if (b.kind === 'text' && hasTool && b.text && b.text.trim()) {
          if (isEndStop(m.stopReason)) {
            seg.items.push({ kind: 'reply', html: replyBubbleHtml(seg.key, b.text, m.turnUsage, m.timestamp, m.model), text: b.text, turnUsage: m.turnUsage, model: m.model, ts: m.timestamp })
            seg.replyTs = m.timestamp
          } else {
            seg.items.push({ kind: 'text', html: '', text: b.text })
            seg.texts.push({ text: b.text, ts: m.timestamp, idx: seg.items.length - 1 })
          }
        } else if (b.kind === 'tool_use') {
          if (b.name === 'AskUserQuestion') {
            const it = { kind: 'ask', name: 'AskUserQuestion', zh: '提问', input: b.input, answer: null, html: askLineHtml(false) }
            seg.items.push(it)
            seg.lastAsk = it
          } else {
            const t = toolMeta(b)
            seg.items.push({ kind: 'tool', html: toolLine(b), block: b, name: t.name, zh: t.zh })
            seg.lastTool = b.name
            seg.pendingTools.push(seg.items.length - 1)
          }
        } else if (b.kind === 'tool_result') {
          const fc = normalizeFileChange(b.fileChange) || parseFileChange(b.text)
          if (fc) mergeChanges(seg.changes, fc)
          if (seg.pendingTools.length) {
            const pi = seg.pendingTools.shift()
            const it = seg.items[pi]
            it.done = true
            it.result = typeof b.text === 'string' ? b.text : ''
            it.html = toolLine(it.block, it.result)
          }
          if (seg.lastAsk && seg.lastAsk.answer == null && b.text) {
            seg.lastAsk.answer = String(b.text)
            seg.lastAsk.html = askLineHtml(true)
          }
        }
      }
      if (hasText && !hasTool) {
        const text = m.blocks.filter((b) => b.kind === 'text').map((b) => b.text).join('')
        if (m.stopReason === undefined || isEndStop(m.stopReason)) {
          seg.items.push({ kind: 'reply', html: replyBubbleHtml(seg.key, text, m.turnUsage, m.timestamp, m.model), text, turnUsage: m.turnUsage, model: m.model, ts: m.timestamp })
          seg.replyTs = m.timestamp
        } else {
          seg.items.push({ kind: 'text', html: '', text })
          seg.texts.push({ text, ts: m.timestamp, idx: seg.items.length - 1 })
        }
      }
      if (m.role === 'assistant') {
        seg.finished = m.stopReason !== undefined ? (isEndStop(m.stopReason) ? 1 : 0) : (hasText && !m.blocks.some((b) => b.kind === 'tool_use') ? 1 : 0)
      }
      if (m.timestamp) seg.lastTs = m.timestamp
    }
    closeSeg(true)
    return html
  }

  // ---------- 页面交互（复制 / 代码块 / 大图 / 变更卡收起） ----------
  function bindDelegates(root) {
    const doc = root.ownerDocument || document
    const scope = root.querySelector('#messages') || root
    doc.addEventListener('click', (e) => {
      const t = e.target
      if (!t || !t.closest) return
      const copyBtn = t.closest('.msg-copy')
      if (copyBtn && scope.contains(copyBtn)) {
        const msgEl = copyBtn.closest('.msg')
        const text = msgEl ? messageMd(msgEl.querySelector('.body')) : ''
        if (!text) return
        writeClipboard(text).then((ok) => {
          if (!ok) return
          copyBtn.classList.add('copied')
          const prev = copyBtn.innerHTML
          copyBtn.innerHTML = (I.dshCheck || '✓')
          setTimeout(() => { if (!copyBtn.isConnected) return; copyBtn.classList.remove('copied'); copyBtn.innerHTML = prev }, 1000)
        })
        return
      }
      const cbWrap = t.closest('.cb-wrap')
      if (cbWrap && scope.contains(cbWrap)) { toggleCodeWrap(); return }
      const cbCopy = t.closest('.cb-copy')
      if (cbCopy && scope.contains(cbCopy)) {
        const block = cbCopy.closest('.code-block')
        const codeEl = block && block.querySelector('pre > code')
        const text = codeEl ? codeEl.textContent : ''
        if (!text) return
        writeClipboard(text).then((ok) => { if (ok) cbCopy.classList.add('copied') })
        return
      }
      const chg = t.closest('[data-chg-toggle]')
      if (chg && scope.contains(chg)) {
        const card = chg.closest('.chg')
        if (!card) return
        const open = card.classList.toggle('open')
        const total = card.querySelectorAll('.chg-row').length
        chg.textContent = open ? '收起' : `全部 ${total} 个文件`
        return
      }
      const usage = t.closest('.msg-usage')
      if (usage && scope.contains(usage)) {
        const pop = usage.parentElement && usage.parentElement.querySelector('.usage-pop')
        if (!pop) return
        const open = pop.hidden
        scope.querySelectorAll('.usage-pop:not([hidden])').forEach((p) => { p.hidden = true })
        pop.hidden = !open
        usage.setAttribute('aria-expanded', open ? 'true' : 'false')
        return
      }
      // 大图 lightbox
      const mimg = t.closest('.msg-img')
      if (mimg && scope.contains(mimg)) {
        let lb = doc.getElementById('img-lightbox')
        if (!lb) {
          lb = doc.createElement('div')
          lb.id = 'img-lightbox'
          lb.innerHTML = '<img alt="大图预览">'
          lb.addEventListener('click', () => lb.classList.remove('on'))
          doc.body.appendChild(lb)
        }
        lb.querySelector('img').src = mimg.currentSrc || mimg.src
        lb.classList.add('on')
      }
    })
    doc.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      const lb = doc.getElementById('img-lightbox')
      if (lb) lb.classList.remove('on')
    })
  }

  global.UIDesignSubagentRender = { messagesHtml, bindDelegates }
})(typeof window !== 'undefined' ? window : this)
