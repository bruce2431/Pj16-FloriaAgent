/* 组员会话 · 转录页（2026-11-30；2026-12-04 加自动刷新与插话）
 * 消息流由 subagent-render.js 渲染（移植自 Floria 主应用消息流）；本件只管数据/栏头/输入栏/命令。
 * 数据：GET /gateway/subagent?session=&agent= → 网关转发给在线 CLI，CLI 读 subagents/** 落盘转录
 *      或组员任务 messages 镜像，按 conversationDisplay 投影回执（DisplayMessage[]，最多 200 条 / 2MB）。
 * 插话：POST /gateway/subagent/message {session, agent, text} → CLI 注入组员 pending 队列；
 *       注入记录带 injected 标记，投影后折进「已处理」（与主会话引导消息同形态）。
 *       仅组员（in-process teammate）可插话；子代理只读。
 * 刷新：卡片在场期间轮询（运行中 2s / 其余 5s），保留滚动位置与「已处理」折叠展开态。
 * 公开面：
 *   window.UIDesignSubagentCard = { mount }
 *   mount(root, { agentId, session, status, ns, name, kind, description }) → controller
 *   controller：open({agentId, session, status, name, kind}) / load() / state() / dispatch(cmd, args) / destroy()
 *   命令：open / reload / state
 *   宿主信封（iframe 内）：parent → <ns>-cmd {cmd, args}；回收 <ns>-event {ev:'ack'|'ready', ...}
 */
(function (global) {
  'use strict'

  var POLL_RUNNING_MS = 2000
  var POLL_IDLE_MS = 5000
  var TERMINAL = { completed: 1, failed: 1, killed: 1 }

  function mount(root, opts) {
    var options = opts || {}
    var win = global
    var doc = root.ownerDocument
    var ns = typeof options.ns === 'string' && options.ns ? options.ns : 'floria-subagent-card'
    var state = {
      agentId: typeof options.agentId === 'string' ? options.agentId : '',
      agentType: typeof options.agentType === 'string' ? options.agentType : '',
      description: typeof options.description === 'string' ? options.description : '',
      name: typeof options.name === 'string' ? options.name : '',
      kind: typeof options.kind === 'string' && options.kind ? options.kind : '',
      session: typeof options.session === 'string' ? options.session : '',
      status: typeof options.status === 'string' ? options.status : '',
      loading: false,
      error: '',
      truncated: false,
      count: 0,
      messages: []
    }
    var destroyed = false
    var seq = 0
    var pollTimer = null
    var sending = false
    // 轮询去重签名：内容未变则不重绘（避免 2s 一次的全量重排丢失选中/展开）。
    var lastSig = ''
    var renderer = global.UIDesignSubagentRender || null

    // ---------- 骨架 ----------
    root.innerHTML = ''
    root.className = 'sc-root'
    var bar = el('div', 'sc-bar')
    var title = el('div', 'sc-title', '会话')
    var pill = el('span', 'sc-pill')
    var spacer = el('span', 'sc-spacer')
    var refresh = el('button', 'sc-refresh', '刷新')
    refresh.type = 'button'
    refresh.title = '重新拉取转录'
    bar.appendChild(title)
    bar.appendChild(pill)
    bar.appendChild(spacer)
    bar.appendChild(refresh)
    var scroll = el('div', 'sc-scroll')
    var stream = el('div', 'sc-stream')
    scroll.appendChild(stream)
    var compose = el('div', 'sc-compose')
    var input = el('textarea', 'sc-input')
    input.rows = 1
    input.placeholder = '给组员发消息（运行中会并入「已处理」）'
    var sendBtn = el('button', 'sc-send', '发送')
    sendBtn.type = 'button'
    compose.appendChild(input)
    compose.appendChild(sendBtn)
    var composeErr = el('div', 'sc-compose-err')
    composeErr.hidden = true
    root.appendChild(bar)
    root.appendChild(scroll)
    root.appendChild(compose)
    root.appendChild(composeErr)

    refresh.addEventListener('click', function () { load(false) })
    sendBtn.addEventListener('click', send)
    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
      e.preventDefault()
      send()
    })
    input.addEventListener('input', autoGrow)
    if (renderer && renderer.bindDelegates) renderer.bindDelegates(root)

    // ---------- 工具 ----------
    function el(tag, cls, text) {
      var node = doc.createElement(tag)
      if (cls) node.className = cls
      if (text != null) node.textContent = text
      return node
    }
    function clear(node) {
      while (node.firstChild) node.removeChild(node.firstChild)
    }
    function sendToHost(message) {
      if (win.parent === win) return
      try { win.parent.postMessage(message, '*') } catch (_e) { /* 跨源发送失败忽略 */ }
    }
    function emit(ev, data) {
      sendToHost({ type: ns + '-event', ev: ev, data: data || {} })
    }
    function snapshot() {
      return {
        agentId: state.agentId,
        session: state.session,
        status: state.status,
        loading: state.loading,
        error: state.error,
        truncated: state.truncated,
        count: state.count
      }
    }
    function isTeammate() {
      if (state.kind) return state.kind === 'teammate'
      return state.agentId.indexOf('@') >= 0
    }
    function isTerminal() {
      return !!TERMINAL[state.status]
    }
    function agentTitleText() {
      var name = state.name || state.description || state.agentId || '代理'
      return name + '的消息'
    }
    function autoGrow() {
      input.style.height = 'auto'
      input.style.height = Math.min(input.scrollHeight, 120) + 'px'
    }
    function setComposeError(text) {
      composeErr.textContent = text || ''
      composeErr.hidden = !text
    }

    // ---------- 渲染 ----------
    function renderPill() {
      var text = ''
      var cls = 'sc-pill'
      if (state.loading) { text = '读取中'; cls += ' running' }
      else if (state.error) { text = '不可用' }
      else if (state.status === 'running') { text = '运行中'; cls += ' running' }
      else if (state.status === 'idle') { text = '空闲' }
      else if (state.status === 'failed') { text = '失败'; cls += ' failed' }
      else if (state.status === 'killed') { text = '已停止' }
      else if (state.status === 'completed') { text = '已完成' }
      else if (state.status === 'unknown') { text = '状态未知' }
      else if (state.count) { text = state.count + ' 条' }
      pill.className = cls
      pill.textContent = text
      pill.hidden = !text
      refresh.disabled = state.loading
    }

    function renderCompose() {
      var show = isTeammate()
      compose.hidden = !show
      composeErr.hidden = !composeErr.textContent
      if (!show) return
      var disabled = isTerminal() || sending || state.loading && !state.messages.length
      input.disabled = disabled
      sendBtn.disabled = disabled
      sendBtn.textContent = sending ? '发送中…' : '发送'
      if (isTerminal()) input.placeholder = '组员已结束'
    }

    function captureView() {
      var open = {}
      var list = stream.querySelectorAll('details[data-m]')
      for (var i = 0; i < list.length; i++) {
        var k = list[i].getAttribute('data-m')
        if (k != null) open[k] = list[i].open
      }
      return {
        scrollTop: scroll.scrollTop,
        atBottom: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 48,
        open: open
      }
    }
    function restoreView(view) {
      if (!view) { scroll.scrollTop = scroll.scrollHeight; return }
      var list = stream.querySelectorAll('details[data-m]')
      for (var i = 0; i < list.length; i++) {
        var k = list[i].getAttribute('data-m')
        if (k != null && Object.prototype.hasOwnProperty.call(view.open, k)) list[i].open = view.open[k]
      }
      scroll.scrollTop = view.atBottom ? scroll.scrollHeight : view.scrollTop
    }

    function render(view) {
      title.textContent = agentTitleText()
      doc.title = agentTitleText()
      renderPill()
      renderCompose()
      if (state.loading && !state.messages.length) {
        clear(stream)
        stream.appendChild(el('div', 'sc-hint', '正在读取转录…'))
        return
      }
      if (state.error && !state.messages.length) {
        clear(stream)
        var err = el('div', 'sc-hint sc-err')
        err.appendChild(el('div', null, state.error))
        var retry = el('button', 'sc-refresh', '重试')
        retry.type = 'button'
        retry.addEventListener('click', function () { load(false) })
        err.appendChild(retry)
        stream.appendChild(err)
        return
      }
      clear(stream)
      if (state.error) stream.appendChild(el('div', 'sc-hint sc-err', '刷新失败：' + state.error))
      if (!state.messages.length) {
        stream.appendChild(el('div', 'sc-hint', state.status === 'running' ? '组员刚启动，暂无输出' : '暂无转录内容'))
        return
      }
      if (state.truncated) {
        stream.appendChild(el('div', 'sc-hint sc-trunc', '内容过长，仅显示最近 200 条 / 2MB'))
      }
      if (renderer) {
        stream.innerHTML = renderer.messagesHtml(state.messages, {
          running: state.status === 'running',
          session: state.session
        })
      }
      restoreView(view)
    }

    // ---------- 数据 ----------
    function load(quiet) {
      if (!state.agentId) {
        state.error = '缺少代理标识'
        state.loading = false
        render()
        schedulePoll()
        return Promise.resolve({ ok: false, error: state.error })
      }
      var mySeq = ++seq
      var view = quiet ? captureView() : null
      state.loading = true
      if (!quiet) {
        state.error = ''
        render(view)
      } else {
        renderPill()
        renderCompose()
      }
      var url = '/gateway/subagent?session=' + encodeURIComponent(state.session) +
        '&agent=' + encodeURIComponent(state.agentId)
      return win.fetch(url, { cache: 'no-store' })
        .then(function (res) {
          return res.json().catch(function () { return {} }).then(function (data) {
            return { res: res, data: data }
          })
        })
        .then(function (r) {
          if (mySeq !== seq || destroyed) return { ok: false, error: '已取消' }
          state.loading = false
          if (!r.res.ok) {
            state.error = (r.data && typeof r.data.error === 'string' && r.data.error) || ('读取失败（HTTP ' + r.res.status + '）')
            if (!quiet) {
              state.messages = []
              state.count = 0
            }
            render(view)
            schedulePoll()
            return { ok: false, error: state.error }
          }
          state.error = ''
          state.messages = r.data && Array.isArray(r.data.messages) ? r.data.messages : []
          state.truncated = !!(r.data && r.data.truncated)
          // 冻结回执形状 {agentId, agentType, description, status, messages, truncated}：
          // 元数据以网关回执为准，覆盖打开时 payload 的旧值。
          if (r.data && typeof r.data.status === 'string' && r.data.status) state.status = r.data.status
          if (r.data && typeof r.data.agentType === 'string' && r.data.agentType) state.agentType = r.data.agentType
          if (r.data && typeof r.data.description === 'string') state.description = r.data.description
          if (!state.name && state.description) state.name = state.description
          state.count = state.messages.length
          var sig = JSON.stringify([state.messages, state.status, state.truncated, state.description])
          if (!quiet || sig !== lastSig) {
            lastSig = sig
            render(view)
          } else {
            renderPill()
          }
          schedulePoll()
          return { ok: true, count: state.count }
        })
        .catch(function (e) {
          if (mySeq !== seq || destroyed) return { ok: false, error: '已取消' }
          state.loading = false
          state.error = '读取失败：' + ((e && e.message) || e)
          if (!quiet) {
            state.messages = []
            state.count = 0
          }
          render(view)
          schedulePoll()
          return { ok: false, error: state.error }
        })
    }

    function schedulePoll() {
      if (pollTimer) { clearTimeout(pollTimer); pollTimer = null }
      if (destroyed || !state.agentId) return
      var delay = state.status === 'running' ? POLL_RUNNING_MS : POLL_IDLE_MS
      pollTimer = setTimeout(function () {
        pollTimer = null
        if (destroyed) return
        if (doc.hidden) { schedulePoll(); return }
        load(true)
      }, delay)
    }

    // ---------- 插话 ----------
    function send() {
      if (sending) return
      var text = input.value.trim()
      if (!text) return
      if (!isTeammate()) { setComposeError('子代理不支持插话'); return }
      sending = true
      setComposeError('')
      renderCompose()
      var body = JSON.stringify({ session: state.session, agent: state.agentId, text: text })
      win.fetch('/gateway/subagent/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body
      })
        .then(function (res) {
          return res.json().catch(function () { return {} }).then(function (data) {
            return { res: res, data: data }
          })
        })
        .then(function (r) {
          sending = false
          if (!r.res.ok) {
            setComposeError((r.data && r.data.error) || ('发送失败（HTTP ' + r.res.status + '）'))
            renderCompose()
            return
          }
          input.value = ''
          autoGrow()
          renderCompose()
          emit('sent', { agentId: state.agentId })
          // React 任务态提交在回执之后，稍等一拍再拉，避免读到注入前的快照。
          setTimeout(function () { if (!destroyed) load(true) }, 200)
        })
        .catch(function (e) {
          sending = false
          setComposeError('发送失败：' + ((e && e.message) || e))
          renderCompose()
        })
    }

    // ---------- 命令 ----------
    function open(args) {
      var a = args || {}
      if (typeof a.agentId === 'string' && a.agentId) state.agentId = a.agentId
      if (typeof a.session === 'string') state.session = a.session
      if (typeof a.status === 'string') state.status = a.status
      if (typeof a.agentType === 'string') state.agentType = a.agentType
      if (typeof a.description === 'string') state.description = a.description
      if (typeof a.name === 'string' && a.name) state.name = a.name
      if (typeof a.kind === 'string' && a.kind) state.kind = a.kind
      state.messages = []
      state.count = 0
      state.truncated = false
      state.error = ''
      lastSig = ''
      emit('open', snapshot())
      return load(false)
    }

    var COMMANDS = {
      open: function (a) { return open(a) },
      reload: function () { return load(false) },
      state: function () { return snapshot() }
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

    function onMessage(e) {
      var d = e.data
      if (!d || d.type !== ns + '-cmd') return
      if (e.source !== win.parent) return
      dispatch(d.cmd, d.args).then(function (res) {
        sendToHost({ type: ns + '-event', ev: 'ack', cmd: d.cmd, ok: res.ok, result: res.result, error: res.error })
      })
    }
    function onVisibility() {
      if (doc.hidden || destroyed) return
      if (pollTimer) { clearTimeout(pollTimer); pollTimer = null }
      if (state.agentId) load(true)
    }
    win.addEventListener('message', onMessage)
    doc.addEventListener('visibilitychange', onVisibility)

    // ---------- 启动 ----------
    render()
    if (state.agentId) load(false)
    if (win.parent !== win) {
      sendToHost({ type: ns + '-event', ev: 'ready', data: { ns: ns, cmds: Object.keys(COMMANDS), state: snapshot() } })
    }

    return {
      open: function (args) { return dispatch('open', args) },
      load: function () { return dispatch('reload') },
      state: function () { return snapshot() },
      dispatch: dispatch,
      destroy: function () {
        if (destroyed) return
        destroyed = true
        if (pollTimer) { clearTimeout(pollTimer); pollTimer = null }
        win.removeEventListener('message', onMessage)
        doc.removeEventListener('visibilitychange', onVisibility)
        root.innerHTML = ''
        root.classList.remove('sc-root')
      }
    }
  }

  global.UIDesignSubagentCard = { mount: mount }
})(typeof window !== 'undefined' ? window : this)
