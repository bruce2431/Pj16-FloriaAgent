/* 插件信息 · 纯组件（零控制台依赖，由侧边浏览器内部页渲染）
 *
 * 数据契约（同源 fetch）：
 *   项目（label 非空）：GET /gateway/plugins?label=<label>
 *     → { label, plugins: [{n,d,v,repo,inst,k,en}], skills: [{n,d,repo,inst,k,en}] }
 *   全局（label 为空）：GET /gateway/plugins
 *     → { workspace, plugins: { personal: [...] }, skills: { personal: [...] } }
 *   技能正文（可选）：GET /gateway/file?label=<label>&path=.claude/skills/<k>/SKILL.md
 *     项目内可取；全局路径被 dot 守卫 403，属预期，直接跳过。
 *
 * 公开面：
 *   window.UIDesignPluginCard = { mount }
 *   mount(root, { name, kind, label, ns }) → controller
 *   controller：open({name, kind, label}) / reload() / state() / dispatch(cmd, args) / destroy()
 *   命令：open / reload / state
 *   宿主信封（iframe 内）：parent → <ns>-cmd {cmd, args}；回收 <ns>-event {ev:'ack'|'ready', ...}
 */
(function (global) {
  'use strict'

  var DEFAULT_NS = 'floria-plugin-card'

  function esc(v) {
    return String(v).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
    })
  }

  function mount(root, options) {
    if (!root) throw new Error('mount 需要根节点')
    var doc = root.ownerDocument
    var win = doc.defaultView || global
    var opts = options || {}
    var ns = typeof opts.ns === 'string' && opts.ns ? opts.ns : DEFAULT_NS
    var destroyed = false

    var state = {
      name: typeof opts.name === 'string' ? opts.name.trim() : '',
      kind: opts.kind === 'plugin' || opts.kind === 'skill' ? opts.kind : '',
      label: typeof opts.label === 'string' ? opts.label.trim() : '',
      busy: false,
      failure: '',
      notFound: false,
      item: null,
      type: '',
      skillBody: ''
    }

    root.classList.add('pc-root')
    root.innerHTML = [
      '<div class="pc-head">',
      '  <span class="pc-kicker"></span>',
      '  <span class="pc-title"></span>',
      '</div>',
      '<div class="pc-body"></div>',
      '<p class="pc-status" hidden></p>'
    ].join('\n')

    var kickerEl = root.querySelector('.pc-kicker')
    var titleEl = root.querySelector('.pc-title')
    var body = root.querySelector('.pc-body')
    var statusEl = root.querySelector('.pc-status')

    function sendToHost(message) {
      if (win.parent === win) return
      try { win.parent.postMessage(message, '*') } catch (_e) { /* 忽略跨源发送失败 */ }
    }
    function emit(ev, data) {
      sendToHost({ type: ns + '-event', ev: ev, data: data || {} })
    }

    function sourcePath(type, k) {
      var base = type === 'skill' ? '.claude/skills/' : '.claude/plugins/'
      return base + (k || state.name)
    }

    function snapshot() {
      return {
        ns: ns,
        name: state.name,
        kind: state.kind,
        label: state.label,
        type: state.type,
        found: !!state.item,
        enabled: state.item ? !!state.item.en : null,
        hasBody: !!state.skillBody,
        busy: state.busy,
        failure: state.failure || null
      }
    }

    function pick(list, listType) {
      if (!Array.isArray(list)) return null
      // 命令名带命名空间（`<插件>:<目录>:<命令>`），摘要「插件」行给的是命令名；取首段再匹配插件名/键。
      var base = state.name.indexOf(':') >= 0 ? state.name.slice(0, state.name.indexOf(':')) : ''
      for (var i = 0; i < list.length; i++) {
        var it = list[i]
        if (!it) continue
        var n = String(it.n || '')
        var k = String(it.k || '')
        if (n === state.name || k === state.name || (base && (n === base || k === base))) {
          return { item: it, type: listType }
        }
      }
      return null
    }

    function findEntry(plugins, skills) {
      var found = null
      // kind 优先：插件/技能分别在对应列表里找；找不到再查另一列表。
      if (state.kind === 'plugin') found = pick(plugins, 'plugin') || pick(skills, 'skill')
      else if (state.kind === 'skill') found = pick(skills, 'skill') || pick(plugins, 'plugin')
      else found = pick(plugins, 'plugin') || pick(skills, 'skill')
      return found
    }

    function loadSkillBody(item) {
      if (!state.label) return Promise.resolve('')
      var url = '/gateway/file?label=' + encodeURIComponent(state.label) +
        '&path=' + encodeURIComponent('.claude/skills/' + (item.k || state.name) + '/SKILL.md')
      return win.fetch(url, { cache: 'no-store', credentials: 'same-origin' })
        .then(function (res) {
          if (!res.ok) return ''
          return res.text()
        })
        .catch(function () { return '' })
    }

    function load() {
      if (!state.name) {
        state.busy = false
        state.failure = ''
        state.notFound = true
        state.item = null
        render()
        return Promise.resolve({ ok: false, error: '缺少插件名称' })
      }
      state.busy = true
      state.failure = ''
      state.notFound = false
      state.item = null
      state.skillBody = ''
      render()
      var url = '/gateway/plugins' + (state.label ? '?label=' + encodeURIComponent(state.label) : '')
      return win.fetch(url, { cache: 'no-store', credentials: 'same-origin' })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status)
          return res.json()
        })
        .then(function (data) {
          if (!data || typeof data !== 'object') throw new Error('响应无效')
          var plugins, skills
          if (state.label) {
            plugins = data.plugins
            skills = data.skills
          } else {
            plugins = data.plugins && data.plugins.personal
            skills = data.skills && data.skills.personal
          }
          var found = findEntry(plugins, skills)
          if (!found) {
            state.busy = false
            state.notFound = true
            render()
            emit('loaded', { name: state.name, found: false })
            return { ok: true, state: snapshot() }
          }
          state.item = found.item
          state.type = found.type
          if (found.type === 'skill') {
            return loadSkillBody(found.item).then(function (text) {
              state.skillBody = text
              state.busy = false
              render()
              emit('loaded', { name: state.name, found: true, type: state.type })
              return { ok: true, state: snapshot() }
            })
          }
          state.busy = false
          render()
          emit('loaded', { name: state.name, found: true, type: state.type })
          return { ok: true, state: snapshot() }
        })
        .catch(function (err) {
          state.busy = false
          state.failure = '读取插件信息失败：' + String((err && err.message) || err)
          render()
          emit('load-failed', { error: state.failure })
          return { ok: false, error: state.failure }
        })
    }

    function render() {
      kickerEl.textContent = state.type === 'skill' ? '技能' : state.type === 'plugin' ? '插件' : '插件 / 技能'
      titleEl.textContent = state.name || '插件信息'
      if (doc.title !== undefined) doc.title = state.name || '插件信息'
      root.setAttribute('data-state', state.notFound ? 'empty' : state.failure ? 'error' : state.busy ? 'busy' : 'ready')
      statusEl.hidden = !(state.busy || state.failure)
      statusEl.textContent = state.failure ? state.failure : state.busy ? '正在读取…' : ''

      if (state.busy || state.failure) {
        body.innerHTML = ''
        if (state.failure) {
          body.innerHTML = '<div class="pc-fail"><p class="pc-fail-text">' + esc(state.failure) +
            '</p><button type="button" class="pc-retry">重试</button></div>'
          var retry = body.querySelector('.pc-retry')
          if (retry) retry.addEventListener('click', function () { load() })
        }
        return
      }

      if (state.notFound || !state.item) {
        body.innerHTML = '<p class="pc-empty">未找到该插件</p>'
        return
      }

      var it = state.item
      var type = state.type
      var enabled = !!it.en
      var rows = []
      rows.push(row('类型', type === 'skill' ? '技能' : '插件'))
      rows.push(row('名称', it.n || state.name))
      rows.push(row('描述', it.d || '—', true))
      rows.push(row('版本', it.v ? String(it.v) : '—'))
      rows.push(row('状态', '<span class="pc-badge ' + (enabled ? 'on' : 'off') + '">' +
        (enabled ? '已启用' : '已停用') + '</span>'))
      rows.push(row('来源', '<code class="pc-path">' +
        (state.label ? '项目本地 ' : '工作区 ') + esc(sourcePath(type, it.k)) + '</code>'))
      if (it.repo) {
        rows.push(row('上游仓库', '<a class="pc-link" href="' + esc(it.repo) +
          '" target="_blank" rel="noopener noreferrer">' + esc(it.repo) + '</a>'))
      }
      var html = ['<dl class="pc-fields">'].concat(rows)
      if (type === 'skill' && state.skillBody) {
        var lines = state.skillBody.replace(/\r\n?/g, '\n').split('\n')
        html.push('</dl><section class="pc-skill"><h2 class="pc-skill-title">SKILL.md</h2>' +
          '<pre class="pc-skill-body">' + lines.map(function (l) {
            return esc(l === '' ? '\u00a0' : l)
          }).join('\n') + '</pre></section>')
      } else {
        html.push('</dl>')
      }
      body.innerHTML = html.join('')

      function row(label, value, htmlValue) {
        return '<div class="pc-row"><dt>' + esc(label) + '</dt><dd>' + (htmlValue ? value : esc(value)) + '</dd></div>'
      }
    }

    function open(args) {
      var a = args || {}
      if (typeof a.name === 'string' && a.name.trim()) state.name = a.name.trim()
      if (a.kind === 'plugin' || a.kind === 'skill') state.kind = a.kind
      if (typeof a.label === 'string') state.label = a.label.trim()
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
        return { ok: true, result: r === undefined ? null : r }
      }).catch(function (err) {
        return { ok: false, error: String((err && err.message) || err) }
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

    render()
    load()
    if (win.parent !== win) {
      sendToHost({ type: ns + '-event', ev: 'ready', data: { ns: ns, cmds: Object.keys(COMMANDS), state: snapshot() } })
    }

    return {
      open: function (args) { return dispatch('open', args) },
      reload: function () { return dispatch('reload') },
      state: function () { return snapshot() },
      dispatch: dispatch,
      destroy: function () {
        if (destroyed) return
        destroyed = true
        win.removeEventListener('message', onMessage)
        root.innerHTML = ''
        root.classList.remove('pc-root')
        root.removeAttribute('data-state')
      }
    }
  }

  global.UIDesignPluginCard = { mount: mount }
})(typeof window !== 'undefined' ? window : this)
