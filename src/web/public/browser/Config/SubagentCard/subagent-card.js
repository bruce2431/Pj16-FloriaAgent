/* 子代理会话 · 只读转录页（2026-11-30）
 * 消息流由 subagent-render.js 渲染（移植自 Floria 主应用消息流）；本件只管数据/栏头/命令。
 * 数据：GET /gateway/subagent?session=&agent= → 网关转发给在线 CLI，CLI 读 subagents/** 落盘
 *      转录并按 conversationDisplay 投影回执（DisplayMessage[]，最多 200 条 / 2MB）。
 * 公开面：
 *   window.UIDesignSubagentCard = { mount }
 *   mount(root, { agentId, session, status, ns }) → controller
 *   controller：open({agentId, session, status}) / load() / state() / dispatch(cmd, args) / destroy()
 *   命令：open / reload / state
 *   宿主信封（iframe 内）：parent → <ns>-cmd {cmd, args}；回收 <ns>-event {ev:'ack'|'ready', ...}
 */
(function (global) {
  'use strict'

  function mount(root, opts) {
    var options = opts || {}
    var win = global
    var doc = root.ownerDocument
    var ns = typeof options.ns === 'string' && options.ns ? options.ns : 'floria-subagent-card'
    var state = {
      agentId: typeof options.agentId === 'string' ? options.agentId : '',
      agentType: typeof options.agentType === 'string' ? options.agentType : '',
      description: typeof options.description === 'string' ? options.description : '',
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
    var renderer = global.UIDesignSubagentRender || null

    // ---------- 骨架 ----------
    root.innerHTML = ''
    root.className = 'sc-root'
    var bar = el('div', 'sc-bar')
    var title = el('div', 'sc-title', '子代理会话')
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
    root.appendChild(bar)
    root.appendChild(scroll)

    refresh.addEventListener('click', function () { load() })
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

    function render() {
      var shortId = state.agentId ? state.agentId.slice(0, 10) : ''
      var typePrefix = state.agentType ? state.agentType + ' · ' : ''
      title.textContent = shortId ? '子代理 · ' + typePrefix + shortId : '子代理会话'
      doc.title = shortId ? '子代理 · ' + shortId : '子代理会话'
      renderPill()
      clear(stream)
      if (state.loading) {
        stream.appendChild(el('div', 'sc-hint', '正在读取转录…'))
        return
      }
      if (state.error) {
        var err = el('div', 'sc-hint sc-err')
        err.appendChild(el('div', null, state.error))
        var retry = el('button', 'sc-refresh', '重试')
        retry.type = 'button'
        retry.addEventListener('click', function () { load() })
        err.appendChild(retry)
        stream.appendChild(err)
        return
      }
      if (!state.messages.length) {
        stream.appendChild(el('div', 'sc-hint', state.status === 'running' ? '子代理刚启动，暂无输出' : '暂无转录内容'))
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
      scroll.scrollTop = scroll.scrollHeight
    }

    // ---------- 数据 ----------
    function load() {
      if (!state.agentId) {
        state.error = '缺少子代理标识'
        state.loading = false
        render()
        return Promise.resolve({ ok: false, error: state.error })
      }
      var mySeq = ++seq
      state.loading = true
      state.error = ''
      render()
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
            state.messages = []
            state.count = 0
            render()
            return { ok: false, error: state.error }
          }
          state.messages = r.data && Array.isArray(r.data.messages) ? r.data.messages : []
          state.truncated = !!(r.data && r.data.truncated)
          // 冻结回执形状 {agentId, agentType, description, status, messages, truncated}：
          // 元数据以网关回执为准，覆盖打开时 payload 的旧值。
          if (r.data && typeof r.data.status === 'string' && r.data.status) state.status = r.data.status
          if (r.data && typeof r.data.agentType === 'string' && r.data.agentType) state.agentType = r.data.agentType
          if (r.data && typeof r.data.description === 'string') state.description = r.data.description
          state.count = state.messages.length
          render()
          return { ok: true, count: state.count }
        })
        .catch(function (e) {
          if (mySeq !== seq || destroyed) return { ok: false, error: '已取消' }
          state.loading = false
          state.error = '读取失败：' + ((e && e.message) || e)
          state.messages = []
          state.count = 0
          render()
          return { ok: false, error: state.error }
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
      state.messages = []
      state.count = 0
      state.truncated = false
      emit('open', snapshot())
      return load()
    }

    var COMMANDS = {
      open: function (a) { return open(a) },
      reload: function () { return load() },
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
    win.addEventListener('message', onMessage)

    // ---------- 启动 ----------
    render()
    if (state.agentId) load()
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
        win.removeEventListener('message', onMessage)
        root.innerHTML = ''
        root.classList.remove('sc-root')
      }
    }
  }

  global.UIDesignSubagentCard = { mount: mount }
})(typeof window !== 'undefined' ? window : this)
