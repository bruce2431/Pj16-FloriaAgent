/**
 * TerminalCard —— 侧边浏览器「终端」内部页（2026-12-16，xterm.js 真终端，照 dsh ui-sidebar-terminal）。
 * 无输入栏：xterm 隐藏 textarea 接管键盘，屏幕内只有终端文本与闪烁块状光标；提示符含当前工作目录。
 * 输入命令 → POST /gateway/terminal（网关进程内直接执行，shell 链路同 CLI `!命令`）
 * → 轮询 GET /gateway/terminal 取输出快照（running 期间 350ms 一取）→ 只在本页回显，不写转录、不进消息流。
 * 命令：open({session,label}) / state。
 */
(function (global) {
  'use strict'

  var ns = 'floria-terminal-card'
  var POLL_MS = 350

  var THEME = {
    background: '#0c0c0c',
    foreground: '#d4d4d4',
    cursor: '#d4d4d4',
    cursorAccent: '#0c0c0c',
    selectionBackground: '#264f78',
    black: '#1e1e1e',
    red: '#f87171',
    green: '#22c55e',
    yellow: '#e5c07b',
    blue: '#60a5fa',
    magenta: '#c678dd',
    cyan: '#56b6c2',
    white: '#d4d4d4',
    brightBlack: '#6b7280',
    brightRed: '#fca5a5',
    brightGreen: '#86efac',
    brightYellow: '#fde68a',
    brightBlue: '#93c5fd',
    brightMagenta: '#e9a3f5',
    brightCyan: '#7dd3fc',
    brightWhite: '#f4f4f5',
  }

  function mount(root, opts) {
    var doc = document
    var win = global
    var o = opts || {}
    var state = {
      session: str(o.session),
      label: str(o.label),
      cwd: '',
      running: false,
    }
    var entries = [] // { command, text, running, exitCode, interrupted, error }
    var history = []
    var histIdx = 0
    var line = ''
    var promptShown = false
    var destroyed = false
    var pollTimer = null
    var fitTimer = null
    var idleTimer = null
    var IDLE_POLL_MS = 1000

    function str(v) {
      return typeof v === 'string' ? v : ''
    }

    function escAnsi(s) {
      // 显示用路径片段，去掉控制字符避免破坏终端状态
      return String(s == null ? '' : s).replace(/[\x00-\x1f\x7f]/g, '')
    }

    function displayCwd() {
      var p = escAnsi(state.cwd).replace(/\\/g, '/')
      if (p.length > 52) p = '…' + p.slice(-51)
      return p
    }

    function prompt() {
      var cwd = displayCwd()
      return (cwd ? '\x1b[36m' + cwd + '\x1b[0m ' : '') + '\x1b[32m$\x1b[0m '
    }

    root.innerHTML =
      '<div class="tm-root">' +
      '<div class="tm-screen"></div>' +
      '<button type="button" class="tm-stop" hidden>停止</button>' +
      '</div>'
    var screenEl = root.querySelector('.tm-screen')
    var stopEl = root.querySelector('.tm-stop')

    if (!global.Terminal || !global.FitAddon) {
      screenEl.textContent = 'xterm 资源未加载'
      return { open: function () { return Promise.resolve({ ok: false, error: 'xterm 未加载' }) }, state: function () { return {} }, dispatch: function () { return Promise.resolve({ ok: false, error: 'xterm 未加载' }) }, destroy: function () {} }
    }

    var term = new global.Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      fontSize: 13,
      lineHeight: 1.35,
      fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, ui-monospace, SFMono-Regular, Menlo, monospace',
      theme: THEME,
      scrollback: 2000,
      convertEol: true,
    })
    var fitAddon = new global.FitAddon.FitAddon()
    term.loadAddon(fitAddon)
    term.open(screenEl)

    function refit() {
      if (destroyed) return
      try { fitAddon.fit() } catch (_e) { /* 容器不可见时忽略 */ }
    }
    function scheduleRefit() {
      if (fitTimer) return
      fitTimer = setTimeout(function () { fitTimer = null; refit() }, 60)
    }

    function write(s) {
      if (s) term.write(s)
    }
    function writePrompt() {
      if (promptShown) return
      promptShown = true
      write(prompt())
    }
    function eraseLine() {
      // 清当前输入行并重画提示符 + 行缓冲
      write('\r\x1b[K' + prompt() + line)
    }

    function charWidth(ch) {
      var code = ch.charCodeAt(0)
      return code > 0x2e80 ? 2 : 1
    }

    function lastEntry() {
      return entries.length ? entries[entries.length - 1] : null
    }

    function schedule() {
      if (destroyed) return
      if (pollTimer) { clearTimeout(pollTimer); pollTimer = null }
      if (!state.running) return
      if (doc.hidden) return
      pollTimer = setTimeout(function () {
        pollTimer = null
        poll()
      }, POLL_MS)
    }
    // 空闲轮询：拾取 CLI `!命令` 上报到网关缓冲的新条目。
    function scheduleIdle() {
      if (destroyed || doc.hidden || idleTimer) return
      idleTimer = setTimeout(function () {
        idleTimer = null
        if (destroyed || doc.hidden || state.running || !state.session) { scheduleIdle(); return }
        poll().then(function () { scheduleIdle() })
      }, IDLE_POLL_MS)
    }

    // 拉网关缓冲快照：流式增量写入 xterm；结束补换行/退出信息并重画提示符。
    function poll() {
      if (destroyed || !state.session) return Promise.resolve()
      return fetch('/gateway/terminal?session=' + encodeURIComponent(state.session), { cache: 'no-store' })
        .then(function (res) { return res.ok ? res.json() : null })
        .then(function (d) {
          if (destroyed || !d) return
          if (typeof d.cwd === 'string' && d.cwd) state.cwd = d.cwd
          if (!d.command) {
            var pending = lastEntry()
            if (pending && pending.running) finishEntry(pending, null, true)
            return
          }
          var cur = lastEntry()
          if (!cur || cur.requestId !== (d.requestId || '') || cur.command !== d.command) {
            if (promptShown) { write('\r\n'); promptShown = false }
            cur = { requestId: d.requestId || '', command: d.command, text: '', written: 0, running: true, exitCode: null, interrupted: false, error: '' }
            entries.push(cur)
            promptShown = false
            write(prompt() + d.command + '\r\n')
          }
          var text = typeof d.text === 'string' ? d.text : ''
          if (text.length > cur.written) {
            if (text.slice(0, cur.written) === cur.text) {
              write(text.slice(cur.written))
            } else {
              // 缓冲重写（截断/替换）：整段重画
              write('\r\x1b[K' + text)
            }
            cur.text = text
            cur.written = text.length
          }
          if (d.running !== true) {
            finishEntry(cur, typeof d.exitCode === 'number' ? d.exitCode : null, d.interrupted === true)
            return
          }
          state.running = true
          stopEl.hidden = false
          schedule()
        })
        .catch(function () { /* 网络抖动：下一轮再取 */ })
        .then(function () {
          if (destroyed) return
          if (state.running) { if (!pollTimer) schedule() }
          else scheduleIdle()
        })
    }

    function finishEntry(entry, exitCode, interrupted) {
      if (!entry.running) return
      entry.running = false
      entry.exitCode = exitCode
      entry.interrupted = interrupted === true
      var text = entry.text || ''
      if (text && text.charAt(text.length - 1) !== '\n') write('\r\n')
      if (entry.interrupted) write('^C\r\n')
      else if (typeof exitCode === 'number' && exitCode !== 0) write('\x1b[90m[退出码 ' + exitCode + ']\x1b[0m\r\n')
      state.running = false
      stopEl.hidden = true
      if (promptShown) { promptShown = false; write('\r\n') }
      promptShown = false
      writePrompt()
    }

    function submitLine() {
      var cmd = line
      line = ''
      promptShown = false
      write('\r\n')
      if (!cmd.trim()) {
        writePrompt()
        return
      }
      history.push(cmd)
      histIdx = history.length
      if (state.running) {
        write('\x1b[90m终端已有命令在运行\x1b[0m\r\n')
        writePrompt()
        return
      }
      var entry = { requestId: '', command: cmd, text: '', written: 0, running: true, exitCode: null, interrupted: false, error: '' }
      entries.push(entry)
      state.running = true
      stopEl.hidden = false
      fetch('/gateway/terminal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: state.session, command: cmd }),
      })
        .then(function (res) {
          return res.json().catch(function () { return null }).then(function (d) {
            if (!res.ok || (d && d.ok === false)) {
              entry.running = false
              write('\x1b[31m' + ((d && d.error) || ('请求失败（HTTP ' + res.status + '）')) + '\x1b[0m\r\n')
              state.running = false
              stopEl.hidden = true
              promptShown = false
              writePrompt()
              scheduleIdle()
              return
            }
            if (typeof d.cwd === 'string' && d.cwd) state.cwd = d.cwd
            if (typeof d.requestId === 'string' && d.requestId) entry.requestId = d.requestId
            poll()
          })
        })
        .catch(function (e) {
          entry.running = false
          write('\x1b[31m' + String((e && e.message) || e) + '\x1b[0m\r\n')
          state.running = false
          stopEl.hidden = true
          promptShown = false
          writePrompt()
        })
    }

    function handleCtrlC() {
      if (state.running) {
        stop()
        return
      }
      write('^C\r\n')
      line = ''
      promptShown = false
      writePrompt()
    }

    function stop() {
      if (!state.running || !state.session) return
      fetch('/gateway/terminal/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: state.session }),
      }).then(function () { poll() }).catch(function () { /* 忽略 */ })
    }

    function histPrev() {
      if (!history.length) return
      if (histIdx > 0) histIdx--
      line = history[histIdx] || ''
      eraseLine()
    }
    function histNext() {
      if (!history.length) return
      if (histIdx < history.length) histIdx++
      line = histIdx < history.length ? (history[histIdx] || '') : ''
      eraseLine()
    }

    function onData(data) {
      if (!state.session || destroyed) return
      if (data === '\x03') { handleCtrlC(); return }
      if (data === '\x1b[A') { histPrev(); return }
      if (data === '\x1b[B') { histNext(); return }
      if (data === '\x1b[C' || data === '\x1b[D' || data === '\x1b[H' || data === '\x1b[F') return
      if (data.charAt(0) === '\x1b') return
      if (data === '\x7f' || data === '\b') {
        if (!line.length) return
        var chars = Array.from(line)
        var removed = chars.pop()
        line = chars.join('')
        var w = charWidth(removed || 'a')
        if (w === 2) write('\b\b  \b\b')
        else write('\b \b')
        return
      }
      if (data === '\t') return
      // 逐字符处理（粘贴/IME 提交可能一次给多字符）
      var out = ''
      for (var i = 0; i < data.length; i++) {
        var ch = data.charAt(i)
        var code = data.charCodeAt(i)
        if (ch === '\r' || ch === '\n') {
          if (out) { write(out); out = '' }
          submitLine()
          continue
        }
        if (code < 32) continue
        line += ch
        out += ch
      }
      if (out) write(out)
    }

    // 初次进入/重开：取网关快照恢复当前命令与输出。
    function load() {
      if (!state.session) {
        return Promise.resolve(snapshot())
      }
      return fetch('/gateway/terminal?session=' + encodeURIComponent(state.session), { cache: 'no-store' })
        .then(function (res) { return res.ok ? res.json() : null })
        .then(function (d) {
          if (destroyed || !d) { writePrompt(); return }
          if (typeof d.cwd === 'string' && d.cwd) state.cwd = d.cwd
          if (!d.command) { writePrompt(); return }
          var text = typeof d.text === 'string' ? d.text : ''
          var entry = {
            requestId: d.requestId || '',
            command: d.command,
            text: text,
            written: text.length,
            running: d.running === true,
            exitCode: typeof d.exitCode === 'number' ? d.exitCode : null,
            interrupted: d.interrupted === true,
            error: '',
          }
          entries = [entry]
          write(prompt() + d.command + '\r\n')
          if (text) write(text)
          if (entry.running) {
            state.running = true
            stopEl.hidden = false
            schedule()
          } else {
            if (text && text.charAt(text.length - 1) !== '\n') write('\r\n')
            if (entry.interrupted) write('^C\r\n')
            else if (typeof entry.exitCode === 'number' && entry.exitCode !== 0) write('\x1b[90m[退出码 ' + entry.exitCode + ']\x1b[0m\r\n')
            promptShown = false
            writePrompt()
          }
        })
        .catch(function () { writePrompt() })
        .then(snapshot)
    }

    function snapshot() {
      var cur = lastEntry()
      return {
        session: state.session,
        label: state.label,
        cwd: state.cwd,
        running: state.running,
        requestId: cur ? (cur.requestId || '') : '',
        command: cur ? cur.command : '',
        text: cur ? cur.text : '',
        exitCode: cur ? cur.exitCode : null,
      }
    }

    // ---------- 卡片命令 ----------
    function open(args) {
      var a = args || {}
      if (typeof a.session === 'string' && a.session) state.session = a.session
      if (typeof a.label === 'string') state.label = a.label
      entries = []
      line = ''
      promptShown = false
      state.running = false
      stopEl.hidden = true
      try { term.reset() } catch (_e) { /* 忽略 */ }
      doc.title = '终端' + (state.label ? ' · ' + state.label : '')
      return load().then(function (r) { scheduleIdle(); return r })
    }

    var COMMANDS = {
      open: function (a) { return open(a) },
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
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
        return
      }
      scheduleRefit()
      if (state.running) poll()
      else { scheduleIdle(); poll() }
    }

    var ro = null
    if (typeof win.ResizeObserver === 'function') {
      ro = new win.ResizeObserver(function () { scheduleRefit() })
      ro.observe(screenEl)
    }

    term.onData(onData)
    stopEl.addEventListener('click', stop)
    root.addEventListener('click', function () { try { term.focus() } catch (_e) { /* 忽略 */ } })
    win.addEventListener('message', onMessage)
    doc.addEventListener('visibilitychange', onVisibility)

    // ---------- 启动 ----------
    doc.title = '终端' + (state.label ? ' · ' + state.label : '')
    refit()
    writePrompt()
    load().then(function () { scheduleIdle() })
    try { term.focus() } catch (_e) { /* 忽略 */ }
    if (win.parent !== win) {
      sendToHost({ type: ns + '-event', ev: 'ready', data: { ns: ns, cmds: Object.keys(COMMANDS), state: snapshot() } })
    }

    return {
      open: function (args) { return dispatch('open', args) },
      state: snapshot,
      dispatch: dispatch,
      destroy: function () {
        if (destroyed) return
        destroyed = true
        if (pollTimer) clearTimeout(pollTimer)
        pollTimer = null
        if (idleTimer) clearTimeout(idleTimer)
        idleTimer = null
        if (fitTimer) clearTimeout(fitTimer)
        fitTimer = null
        if (ro) { try { ro.disconnect() } catch (_e) { /* 忽略 */ } }
        win.removeEventListener('message', onMessage)
        doc.removeEventListener('visibilitychange', onVisibility)
        try { term.dispose() } catch (_e) { /* 忽略 */ }
        root.innerHTML = ''
      },
    }
  }

  global.UIDesignTerminalCard = { mount: mount }
})(typeof window !== 'undefined' ? window : this)
