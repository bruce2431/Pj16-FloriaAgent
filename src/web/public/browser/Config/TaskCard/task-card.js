/**
 * TaskCard —— 侧边浏览器「shell标签页」内部页（2026-12-06，方案 A 只读终端观感）。
 * 视觉照终端：顶栏（终端图标 + 命令 + 状态徽章 + 刷新）、命令回显行（$ ...）、紧随其下的
 * 等宽输出（顶部对齐、贴底跟随）、行内状态提示（等待/无输出/错误 + 重试 + 闪烁光标）、
 * 底部状态条（字节/刷新时间/截断）。只读：无输入回写；运行中 2s 自动刷新，终态不轮询。
 * 数据源 = /gateway/task-output?path=<outputFile>（无 outputFile 时回退 /gateway/file）。
 * 命令：open({taskId,session,label,outputFile,command,kind,status}) / reload / state。
 */
(function (global) {
  'use strict'

  var ns = 'floria-task-card'
  var POLL_MS = 2000

  var ICON_REFRESH =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>'
  var ICON_DOWN =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>'

  var STATUS_TEXT = { running: '运行中', completed: '已完成', failed: '失败', killed: '已停止' }

  function mount(root, opts) {
    var doc = document
    var win = global
    var o = opts || {}
    var state = {
      taskId: str(o.taskId),
      session: str(o.session),
      label: str(o.label),
      outputFile: str(o.outputFile),
      command: str(o.command),
      kind: o.kind === 'monitor' ? 'monitor' : 'bash',
      status: normStatus(o.status),
      bytes: 0,
      loaded: false,
      notFound: false,
      error: '',
      truncated: false,
    }
    var destroyed = false
    var pollTimer = null
    var inflight = false
    var lastText = null
    var lastLoadAt = 0
    var stickBottom = true

    root.innerHTML =
      '<div class="tc-root">' +
      '<main class="tc-main">' +
      '<pre class="tc-out"></pre>' +
      '<div class="tc-hint"></div>' +
      '<button type="button" class="tc-jump" title="回到底部" hidden>' + ICON_DOWN + '</button>' +
      '</main>' +
      '<footer class="tc-statusline">' +
      '<span class="tc-status-info"></span>' +
      '<span class="tc-status-right">' +
      '<span class="tc-bar-kind"></span>' +
      '<span class="tc-badge"><i class="tc-dot"></i><span class="tc-badge-text"></span></span>' +
      '<button type="button" class="tc-btn tc-refresh" title="刷新">' + ICON_REFRESH + '</button>' +
      '</span>' +
      '</footer>' +
      '</div>'
    var badgeEl = root.querySelector('.tc-badge')
    var badgeTextEl = root.querySelector('.tc-badge-text')
    var kindEl = root.querySelector('.tc-bar-kind')
    var outEl = root.querySelector('.tc-out')
    var hintEl = root.querySelector('.tc-hint')
    var jumpEl = root.querySelector('.tc-jump')
    var statusInfoEl = root.querySelector('.tc-status-info')
    var refreshEl = root.querySelector('.tc-refresh')

    function str(v) {
      return typeof v === 'string' ? v : ''
    }

    function normStatus(v) {
      return v === 'completed' || v === 'failed' || v === 'killed' ? v : 'running'
    }

    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
      })
    }

    function fmtBytes(n) {
      if (!n) return '0 B'
      if (n < 1024) return n + ' B'
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
      return (n / (1024 * 1024)).toFixed(1) + ' MB'
    }

    function fmtTime(ts) {
      if (!ts) return ''
      var d = new Date(ts)
      var pad = function (x) { return x < 10 ? '0' + x : '' + x }
      return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
    }

    // 优先用 CLI 下发的真实输出文件（绝对路径）；旧快照无该字段时回落按会话推路径。
    function loadUrl() {
      if (state.outputFile) return '/gateway/task-output?path=' + encodeURIComponent(state.outputFile)
      var q = new URLSearchParams()
      if (state.label) q.set('label', state.label)
      q.set('path', '.claude/tasks/' + state.session + '/' + state.taskId + '.output')
      return '/gateway/file?' + q.toString()
    }

    // 子进程输出可能带 Windows 代码页（GBK）中文：严格 UTF-8 解码失败则按 GBK。
    function decodeBytes(buf) {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buf)
      } catch (_e) {
        try { return new TextDecoder('gbk').decode(buf) } catch (_e2) { return new TextDecoder('utf-8').decode(buf) }
      }
    }

    function renderBar() {
      kindEl.textContent = state.kind
      badgeEl.className = 'tc-badge st-' + state.status
      badgeTextEl.textContent = STATUS_TEXT[state.status] || ''
      doc.title = (state.command || state.taskId || 'shell标签页').slice(0, 40)
    }

    function renderStatusline() {
      var parts = [fmtBytes(state.bytes)]
      if (state.status === 'running') parts.push('自动刷新')
      if (lastLoadAt) parts.push('刷新于 ' + fmtTime(lastLoadAt))
      if (state.truncated) parts.push('仅尾部 512KB')
      statusInfoEl.textContent = parts.join(' · ')
      statusInfoEl.title = parts.join(' · ')
    }

    // 行内状态：错误（红，带重试）/ 等待 / 404 / 无输出 / 运行中光标。输出有内容时只显示光标行。
    function renderHint() {
      var cursor = state.status === 'running' ? '<span class="tc-cursor" aria-hidden="true"></span>' : ''
      var html = ''
      if (state.error) {
        // 终端式错误：红字直接输出，不带按钮（运行中下一轮自动刷新重试）。
        html = '<div class="tc-hint-line tc-hint-err">' + esc(state.error) + '</div>'
      } else if (!state.loaded) {
        html = '<div class="tc-hint-line">' + (state.status === 'running' ? '等待输出…' : '加载中…') + cursor + '</div>'
      } else if (state.notFound) {
        html = '<div class="tc-hint-line">' + (state.status === 'running' ? '尚未产生输出…' : '尚未产生输出（输出文件不存在或已清理）。') + cursor + '</div>'
      } else if (!lastText) {
        html = '<div class="tc-hint-line">' + (state.status === 'running' ? '命令已启动，暂无输出…' : '无输出。') + cursor + '</div>'
      } else if (state.status === 'running') {
        html = '<div class="tc-hint-line tc-hint-quiet">' + cursor + '</div>'
      }
      hintEl.innerHTML = html
    }

    function updateJump() {
      jumpEl.hidden = stickBottom || !lastText
    }

    // 命令回显作为滚动流第一行（真实 shell 观感），随输出一起滚动，不固定顶部。
    function outBody() {
      var cmd = state.command || state.taskId || ''
      var text = lastText || ''
      if (!cmd) return text
      return '$ ' + cmd + (text ? '\n' + text : '')
    }

    function renderOut() {
      if (lastText === null && !state.command) return
      var atBottom = stickBottom || outEl.scrollHeight - outEl.scrollTop - outEl.clientHeight <= 8
      outEl.textContent = outBody()
      if (atBottom) outEl.scrollTop = outEl.scrollHeight
      updateJump()
    }

    function load(manual) {
      if (destroyed || inflight) return Promise.resolve(snapshot())
      if (!state.taskId || !state.session) {
        state.error = '缺少任务标识，无法读取输出。'
        renderHint()
        return Promise.resolve(snapshot())
      }
      inflight = true
      return fetch(loadUrl(), { cache: 'no-store' })
        .then(function (res) {
          if (res.ok) {
            return res.arrayBuffer().then(function (buf) {
              state.error = ''
              state.notFound = false
              // 子进程输出可能含 ANSI 颜色/光标序列与 GBK 中文字节：解码后再剥 ANSI。
              var text = decodeBytes(new Uint8Array(buf)).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
              state.bytes = text.length
              state.truncated = res.headers.get('X-Truncated') === '1'
              state.loaded = true
              lastLoadAt = Date.now()
              if (text !== lastText) {
                lastText = text
                renderOut()
              }
            })
          }
          if (res.status === 404) {
            state.error = ''
            state.notFound = true
            state.loaded = true
            lastLoadAt = Date.now()
            return
          }
          return res.text().then(function (text) {
            var brief = ''
            try { brief = (JSON.parse(text) || {}).error || '' } catch (_e) { /* 非 JSON */ }
            state.error = brief || text.slice(0, 200) || ('HTTP ' + res.status)
          })
        })
        .catch(function (e) {
          state.error = String((e && e.message) || e)
        })
        .then(function () {
          inflight = false
          renderHint()
          renderStatusline()
          return snapshot()
        })
    }

    function schedule() {
      if (destroyed) return
      if (pollTimer) clearTimeout(pollTimer)
      // 终态任务不再轮询（输出已定型），仍可手动「刷新」。
      if (state.status !== 'running') return
      if (doc.hidden) return
      pollTimer = setTimeout(function () {
        pollTimer = null
        load(false).then(schedule)
      }, POLL_MS)
    }

    function snapshot() {
      return {
        taskId: state.taskId,
        session: state.session,
        label: state.label,
        outputFile: state.outputFile,
        command: state.command,
        kind: state.kind,
        status: state.status,
        loaded: state.loaded,
        bytes: state.bytes,
        error: state.error,
        truncated: state.truncated,
      }
    }

    // ---------- 命令 ----------
    function open(args) {
      var a = args || {}
      if (typeof a.taskId === 'string' && a.taskId) state.taskId = a.taskId
      if (typeof a.session === 'string') state.session = a.session
      if (typeof a.label === 'string') state.label = a.label
      if (typeof a.outputFile === 'string') state.outputFile = a.outputFile
      if (typeof a.command === 'string') state.command = a.command
      if (typeof a.kind === 'string' && a.kind) state.kind = a.kind === 'monitor' ? 'monitor' : 'bash'
      if (typeof a.status === 'string') state.status = normStatus(a.status)
      lastText = null
      state.loaded = false
      state.notFound = false
      state.error = ''
      state.truncated = false
      state.bytes = 0
      stickBottom = true
      outEl.textContent = ''
      jumpEl.hidden = true
      renderBar()
      renderHint()
      renderStatusline()
      return load(true).then(function (r) {
        schedule()
        return r
      })
    }

    var COMMANDS = {
      open: function (a) { return open(a) },
      reload: function () { return load(true) },
      state: function () { return snapshot() },
    }

    function dispatch(cmd, args) {
      var fn = COMMANDS[cmd]
      if (!fn) return Promise.resolve({ ok: false, error: '未注册的命令 ' + cmd })
      return Promise.resolve().then(function () {
        return fn(args || {})
      }).then(function (r) {
        if (r && r.ok === false) return { ok: false, error: r.error || '命令失败', result: r }
        return { ok: true, result: r }
      }).catch(function (e) {
        return { ok: false, error: String((e && e.message) || e) }
      })
    }

    function sendToHost(payload) {
      if (win.parent === win) return
      try { win.parent.postMessage(payload, '*') } catch (_e) { /* 忽略 */ }
    }

    function onMessage(e) {
      var d = e.data
      if (!d || d.type !== ns + '-cmd') return
      if (e.source !== win.parent) return
      dispatch(d.cmd, d.args).then(function (res) {
        sendToHost({ type: ns + '-event', ev: 'ack', cmd: d.cmd, ok: res.ok, result: res.result, error: res.error })
      })
    }

    function onVisibility() {
      if (doc.hidden || destroyed) {
        if (pollTimer) { clearTimeout(pollTimer); pollTimer = null }
        return
      }
      load(false).then(schedule)
    }

    outEl.addEventListener('scroll', function () {
      stickBottom = outEl.scrollHeight - outEl.scrollTop - outEl.clientHeight <= 8
      updateJump()
    })
    jumpEl.addEventListener('click', function () {
      stickBottom = true
      outEl.scrollTop = outEl.scrollHeight
      updateJump()
    })
    refreshEl.addEventListener('click', function () { load(true) })
    win.addEventListener('message', onMessage)
    doc.addEventListener('visibilitychange', onVisibility)

    // ---------- 启动 ----------
    renderBar()
    renderHint()
    renderStatusline()
    if (state.taskId) {
      load(false).then(function () { schedule() })
    }
    if (win.parent !== win) {
      sendToHost({ type: ns + '-event', ev: 'ready', data: { ns: ns, cmds: Object.keys(COMMANDS), state: snapshot() } })
    }

    return {
      open: function (args) { return dispatch('open', args) },
      reload: function () { return dispatch('reload') },
      state: snapshot,
      dispatch: dispatch,
      destroy: function () {
        if (destroyed) return
        destroyed = true
        if (pollTimer) clearTimeout(pollTimer)
        pollTimer = null
        win.removeEventListener('message', onMessage)
        doc.removeEventListener('visibilitychange', onVisibility)
        root.innerHTML = ''
      },
    }
  }

  global.UIDesignTaskCard = { mount: mount }
})(typeof window !== 'undefined' ? window : this)
