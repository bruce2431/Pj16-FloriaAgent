/* 子代理会话 · 只读转录页（2026-11-30）
 * 形态仿 Floria chat 消息流：用户气泡右、助手/工具左，只做渲染（唯一交互 = 刷新）。
 * 数据：GET /gateway/subagent?session=&agent= → 网关转发给在线 CLI，CLI 读 subagents/** 落盘
 *      转录并按 conversationDisplay 投影回执（DisplayMessage[]，最多 200 条 / 2MB）。
 * 公开面：
 *   window.UIDesignSubagentCard = { mount }
 *   mount(root, { agentId, session, status, ns }) → controller
 *   controller：open({agentId, session, status}) / load() / state() / dispatch(cmd, args) / destroy()
 *   ​命令：open / reload / state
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
    var stream = el('div', 'sc-stream')
    root.appendChild(bar)
    root.appendChild(stream)

    refresh.addEventListener('click', function () { load() })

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

    function blockNode(block) {
      if (!block || typeof block !== 'object') return null
      var kind = block.kind
      if (kind === 'text') {
        if (typeof block.text !== 'string' || !block.text) return null
        var p = el('div', 'sc-text', block.text)
        return p
      }
      if (kind === 'thinking') {
        if (typeof block.text !== 'string' || !block.text) return null
        var d = el('details', 'sc-think')
        d.appendChild(el('summary', null, '思考'))
        d.appendChild(el('div', 'sc-think-body', block.text))
        return d
      }
      if (kind === 'tool_use') {
        var row = el('div', 'sc-tool')
        row.appendChild(el('span', 'sc-tool-name', String(block.name || '工具')))
        if (block.input !== undefined) {
          var det = el('details', 'sc-tool-input')
          det.appendChild(el('summary', null, '参数'))
          det.appendChild(el('pre', null, safeJson(block.input)))
          row.appendChild(det)
        }
        return row
      }
      if (kind === 'tool_result') {
        var text = typeof block.text === 'string' ? block.text : ''
        if (!text) return null
        var res = el('details', 'sc-result')
        res.appendChild(el('summary', null, '工具结果'))
        res.appendChild(el('pre', null, clip(text, 8000)))
        return res
      }
      if (kind === 'image') {
        return el('div', 'sc-image', '图片')
      }
      return null
    }

    function messageNode(msg) {
      if (!msg || typeof msg !== 'object') return null
      var role = msg.role
      var blocks = Array.isArray(msg.blocks) ? msg.blocks : []
      var body = el('div', 'sc-body')
      var hasBody = false
      for (var i = 0; i < blocks.length; i++) {
        var node = blockNode(blocks[i])
        if (!node) continue
        body.appendChild(node)
        hasBody = true
      }
      if (!hasBody) return null
      if (role === 'user') {
        var u = el('div', 'sc-msg sc-user')
        u.appendChild(body)
        return u
      }
      if (role === 'system') {
        var s = el('div', 'sc-sys')
        s.appendChild(body)
        return s
      }
      if (role === 'tool') {
        var t = el('div', 'sc-msg sc-tool-msg')
        t.appendChild(body)
        return t
      }
      var a = el('div', 'sc-msg sc-assistant')
      a.appendChild(body)
      return a
    }

    function renderStream() {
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
      for (var i = 0; i < state.messages.length; i++) {
        var node = messageNode(state.messages[i])
        if (node) stream.appendChild(node)
      }
      if (state.status === 'running') {
        stream.appendChild(el('div', 'sc-hint', '运行中：点「刷新」查看最新进展'))
      }
    }

    function render() {
      var shortId = state.agentId ? state.agentId.slice(0, 10) : ''
      var typePrefix = state.agentType ? state.agentType + ' · ' : ''
      title.textContent = shortId ? '子代理 · ' + typePrefix + shortId : '子代理会话'
      doc.title = shortId ? '子代理 · ' + shortId : '子代理会话'
      renderPill()
      renderStream()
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
          stream.scrollTop = stream.scrollHeight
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
    function safeJson(v) {
      try { return clip(JSON.stringify(v, null, 2), 4000) } catch (_e) { return String(v) }
    }
    function clip(text, max) {
      return text.length > max ? text.slice(0, max) + '\n…（已截断）' : text
    }

    render()
    if (state.agentId) load()
    else render()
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
