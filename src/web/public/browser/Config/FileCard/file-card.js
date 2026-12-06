// 目录标签页（2026-12-06）：侧边浏览器内部页，只读浏览工作区文件与目录。
// 数据：GET /gateway/dir?path=（列目录，回真实绝对路径）、GET /gateway/raw?path=（文件字节）。
// 宿主约定：打开/刷新后发 {ev:'path'}（只更新地址栏）；用户点目录时发 {ev:'navigate'}（宿主入历史栈）。
// 命令：open{path} / refresh / state。路径可为工作区相对或工作区内绝对路径。
/* @module browser/Config/FileCard/file-card.js */
var FloriaFileCard = (function () {
  'use strict'

  var NS = 'floria-file-card'
  var IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif)$/i
  var PDF_RE = /\.pdf$/i
  var TEXT_RE = /\.(txt|md|markdown|json|jsonl|js|mjs|cjs|ts|tsx|jsx|css|scss|html|htm|xml|yml|yaml|toml|ini|cfg|conf|log|sh|bash|ps1|bat|cmd|py|rs|go|java|c|h|cpp|hpp|sql|svelte|vue)$/i

  var win = window
  var doc = document
  var box = null
  var els = {}
  var state = { path: '', abs: '', root: '', entries: [], failure: '', busy: false }
  var preview = null

  function el(tag, cls, attrs) {
    var node = doc.createElement(tag)
    if (cls) node.className = cls
    var map = attrs || {}
    for (var key in map) {
      if (Object.prototype.hasOwnProperty.call(map, key)) node.setAttribute(key, map[key])
    }
    return node
  }

  function enc(value) { return encodeURIComponent(String(value == null ? '' : value)) }

  function rawUrl(path) { return '/gateway/raw?path=' + enc(path) }

  function sendToHost(message) {
    if (win.parent === win) return
    try { win.parent.postMessage(message, '*') } catch (_e) { /* 忽略跨源发送失败 */ }
  }

  function emit(ev, data) {
    sendToHost({ type: NS + '-event', ev: ev, data: data || {} })
  }

  function joinPath(base, name) {
    return base ? base.replace(/\/+$/, '') + '/' + name : name
  }

  function parentPath(path) {
    var parts = String(path || '').split('/').filter(Boolean)
    parts.pop()
    return parts.join('/')
  }

  function fmtSize(n) {
    if (!n && n !== 0) return ''
    if (n < 1024) return n + ' B'
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
    return (n / 1024 / 1024).toFixed(1) + ' MB'
  }

  function fmtTime(ms) {
    if (!ms) return ''
    var d = new Date(ms)
    var pad = function (v) { return String(v).padStart(2, '0') }
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  }

  function folderIcon() {
    return '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><path d="M1.8 4.2c0-.6.5-1.1 1.1-1.1h3l1.2 1.5h5c.6 0 1.1.5 1.1 1.1v6.1c0 .6-.5 1.1-1.1 1.1H2.9c-.6 0-1.1-.5-1.1-1.1V4.2Z"/></svg>'
  }

  function fileIcon() {
    return '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><path d="M4 1.9h5l3 3v9.2H4V1.9Z"/><path d="M9 1.9v3h3"/></svg>'
  }

  function build() {
    box = el('div', 'fc-root')
    var head = el('div', 'fc-head')
    els.crumbs = el('div', 'fc-crumbs')
    head.appendChild(els.crumbs)
    box.appendChild(head)

    var list = el('div', 'fc-list')
    els.list = list
    box.appendChild(list)
  }

  function render() {
    els.crumbs.replaceChildren()
    var parts = String(state.path || '').split('/').filter(Boolean)
    var rootBtn = el('button', 'fc-crumb', { type: 'button', title: state.abs || state.root || '工作区根' })
    rootBtn.textContent = '工作区'
    rootBtn.addEventListener('click', function () { loadDir('', 'navigate') })
    els.crumbs.appendChild(rootBtn)
    var acc = ''
    for (var i = 0; i < parts.length; i++) {
      acc = joinPath(acc, parts[i])
      var sep = el('span', 'fc-crumbSep')
      sep.textContent = '/'
      els.crumbs.appendChild(sep)
      var btn = el('button', 'fc-crumb', { type: 'button' })
      btn.textContent = parts[i]
      ;(function (target) {
        btn.addEventListener('click', function () { loadDir(target, 'navigate') })
      })(acc)
      els.crumbs.appendChild(btn)
    }

    els.list.replaceChildren()
    if (state.failure) {
      var fail = el('div', 'fc-failure')
      fail.textContent = state.failure
      els.list.appendChild(fail)
      return
    }
    if (!state.busy && !state.entries.length) {
      var empty = el('div', 'fc-empty')
      empty.textContent = '空目录'
      els.list.appendChild(empty)
      return
    }
    for (var j = 0; j < state.entries.length; j++) {
      var entry = state.entries[j]
      var isDir = entry.type === 'dir'
      var row = el('button', 'fc-row' + (isDir ? ' dir' : ''), { type: 'button', title: entry.name })
      var ico = el('span', 'fc-ico')
      ico.innerHTML = isDir ? folderIcon() : fileIcon()
      var name = el('span', 'fc-name')
      name.textContent = entry.name
      var meta = el('span', 'fc-meta')
      meta.textContent = isDir ? '目录' : fmtSize(entry.size) + (entry.mtime ? ' · ' + fmtTime(entry.mtime) : '')
      row.appendChild(ico)
      row.appendChild(name)
      row.appendChild(meta)
      ;(function (item) {
        var rel = joinPath(state.path, item.name)
        row.addEventListener('click', function () {
          if (item.type === 'dir') loadDir(rel, 'navigate')
          else openPreview(rel, item)
        })
      })(entry)
      els.list.appendChild(row)
    }
  }

  function loadDir(path, reason, force) {
    // 宿主 open 与页面自身当前目录相同时不重复拉取（后退/前进到同一目录除外由 force 打开）。
    if (!force && reason === 'host' && path === state.path && !state.failure) {
      var same = { path: state.path, abs: state.abs }
      emit('path', same)
      return Promise.resolve({ ok: true, state: snapshot() })
    }
    state.busy = true
    state.failure = ''
    closePreview()
    return fetch('/gateway/dir?path=' + enc(path), { cache: 'no-store' })
      .then(function (r) {
        return r.json().catch(function () { return {} }).then(function (d) {
          if (!r.ok) throw new Error((d && d.error) || ('HTTP ' + r.status))
          return d
        })
      })
      .then(function (d) {
        state.busy = false
        state.path = typeof d.path === 'string' ? d.path : ''
        state.abs = typeof d.abs === 'string' ? d.abs : ''
        state.root = typeof d.root === 'string' ? d.root : ''
        state.entries = Array.isArray(d.entries) ? d.entries : []
        render()
        document.title = state.abs || '文件'
        var info = { path: state.path, abs: state.abs }
        if (reason === 'navigate') emit('navigate', info)
        else emit('path', info)
        return { ok: true, state: snapshot() }
      })
      .catch(function (error) {
        state.busy = false
        state.failure = String((error && error.message) || error)
        render()
        return { ok: false, error: state.failure }
      })
  }

  function closePreview() {
    if (!preview) return
    if (preview.parentNode) preview.parentNode.removeChild(preview)
    preview = null
  }

  function openPreview(relPath, entry) {
    closePreview()
    var wrap = el('div', 'fc-preview')
    var bar = el('div', 'fc-previewBar')
    var name = el('div', 'fc-previewName')
    name.textContent = joinPath(state.path, entry.name)
    name.title = name.textContent
    var download = el('a', 'fc-btn', { href: rawUrl(relPath), download: entry.name, target: '_blank', rel: 'noopener' })
    download.textContent = '下载'
    var close = el('button', 'fc-btn', { type: 'button' })
    close.textContent = '关闭'
    close.addEventListener('click', closePreview)
    bar.appendChild(name)
    bar.appendChild(download)
    bar.appendChild(close)
    var bodyEl = el('div', 'fc-previewBody')
    wrap.appendChild(bar)
    wrap.appendChild(bodyEl)
    box.appendChild(wrap)
    preview = wrap

    if (IMAGE_RE.test(entry.name)) {
      var img = el('img', '', { src: rawUrl(relPath), alt: entry.name })
      bodyEl.appendChild(img)
      return
    }
    if (PDF_RE.test(entry.name)) {
      var frame = el('iframe', '', { src: rawUrl(relPath), title: entry.name })
      bodyEl.appendChild(frame)
      return
    }
    if (TEXT_RE.test(entry.name) && entry.size <= 2 * 1024 * 1024) {
      bodyEl.textContent = '正在读取…'
      fetch(rawUrl(relPath), { cache: 'no-store' })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status)
          return r.text()
        })
        .then(function (text) {
          var pre = el('pre')
          pre.textContent = text
          bodyEl.replaceChildren(pre)
        })
        .catch(function (error) {
          bodyEl.textContent = '读取失败：' + String((error && error.message) || error)
        })
      return
    }
    var note = el('div', 'fc-previewNote')
    note.innerHTML = '该文件不支持预览，可'
    var link = el('a', '', { href: rawUrl(relPath), target: '_blank', rel: 'noopener', download: entry.name })
    link.textContent = '下载'
    note.appendChild(link)
    note.appendChild(doc.createTextNode(' 或使用系统打开。'))
    bodyEl.appendChild(note)
  }

  function snapshot() {
    return {
      ns: NS,
      path: state.path,
      abs: state.abs,
      root: state.root,
      entries: state.entries.length,
      preview: !!preview,
      failure: state.failure || null,
    }
  }

  function dispatch(cmd, args) {
    var a = args || {}
    if (cmd === 'open') return loadDir(typeof a.path === 'string' ? a.path : '', 'host', !!a.force)
    if (cmd === 'refresh') return loadDir(state.path, 'host', true)
    if (cmd === 'state') return Promise.resolve({ ok: true, state: snapshot() })
    if (cmd === 'close' || cmd === 'delete') {
      closePreview()
      return Promise.resolve({ ok: true, state: snapshot() })
    }
    return Promise.resolve({ ok: false, error: '未注册的命令 ' + cmd })
  }

  function onMessage(event) {
    if (event.source !== win.parent) return
    var d = event.data
    if (!d || d.type !== NS + '-cmd' || typeof d.cmd !== 'string') return
    Promise.resolve(dispatch(d.cmd, d.args)).then(function (res) {
      sendToHost({ type: NS + '-event', ev: 'ack', cmd: d.cmd, ok: !res || res.ok !== false, result: res && res.result, state: res && res.state, error: res && res.error })
    })
  }

  function mount(container, options) {
    var opts = options || {}
    build()
    container.replaceChildren(box)
    win.addEventListener('message', onMessage)
    loadDir(typeof opts.path === 'string' ? opts.path : '', 'init')
    emit('ready', { ns: NS, cmds: ['open', 'refresh', 'state', 'close'], state: snapshot() })
    return { load: function (path) { return loadDir(path, 'host') }, state: snapshot, destroy: function () { win.removeEventListener('message', onMessage) } }
  }

  return { mount: mount }
})()
