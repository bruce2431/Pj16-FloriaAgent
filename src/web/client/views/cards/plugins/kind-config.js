// 插件卡 · 子代理 / 命令 / 钩子 / MCP 类
// 四类同构：列表 + 详情 + 表单新建/编辑。数据源 = MGR[kind].personal；
// 写盘走 POST /gateway/config/save（agents/commands 写 Markdown，hooks 合并 settings.json，mcp 合并 .mcp.json）。

import { MgrUI } from '../../../core/mgr-ui.js'
import { I } from '../../../core/icons.js'
import { esc, toast } from '../../../core/util.js'
import { apiUrl } from '../../../engine/gateway.js'
import { MGR, MGR_ERR, MGR_LOADING, loadMgrData } from '../../../sidebar/mgr-data.js'
import { state } from '../../../engine/state.js'
/* @module views/cards/plugins/kind-config.js */
  const configKind = (() => {
  function rows(kind) {
    return (MGR && MGR[kind] && MGR[kind].personal) || []
  }

  function item(x) {
    return { key: x.k, name: x.n, desc: x.d || '暂无描述' }
  }

  function editable(kind, x) {
    if (!x || !x.k) return false
    if (kind === 'agents') return String(x.k).startsWith('.claude/agents/')
    if (kind === 'commands') return String(x.k).startsWith('.claude/commands/')
    if (kind === 'hooks') return true
    if (kind === 'mcp') return String(x.k).startsWith('.mcp.json#')
    return false
  }

  function gridOpts(v, H) {
    LAST_H = H
    if (MGR_LOADING) return { loading: '加载配置中…' }
    if (MGR_ERR) return { error: { message: MGR_ERR }, onRetry: () => loadMgrData(true) }
    const q = (v.q || '').trim().toLowerCase()
    const src = rows(v.kind)
    const list = q
      ? src.filter((x) => String(x.n || '').toLowerCase().includes(q) || String(x.d || '').toLowerCase().includes(q))
      : src
    const spec = specOf(v.kind)
    return {
      items: list.map((x) => ({ ...item(x), icon: spec.icon })),
      empty: '没有匹配的' + spec.title,
      onItem: (key) => H.openDetail(key),
    }
  }

  function detail(body, key, H) {
    LAST_H = H
    const kind = state.mgrView.kind
    const spec = specOf(kind)
    const x = rows(kind).find((r) => r.k === key)
    if (!x) return false
    const name = x.n || key
    const canEdit = editable(kind, x)
    MgrUI.detail(body, {
      typeLabel: spec.typeLabel,
      name,
      sub: spec.typeLabel + ' · ' + (x.src || '本地'),
      icon: spec.icon,
      color: MgrUI.color(name),
      initial: (name[0] || '?').toUpperCase(),
      desc: x.d || '',
      info: spec.info(x),
      onBack() { H.back() },
      onMounted(host) {
        if (!canEdit) return
        const hd = host.querySelector('.mgr-dl-hd')
        if (!hd) return
        const btn = document.createElement('button')
        btn.className = 'mgr-act'
        btn.type = 'button'
        btn.title = '编辑'
        btn.dataset.cfgEdit = '1'
        btn.innerHTML = I.pen
        btn.addEventListener('click', () => openForm(kind, x, H))
        hd.appendChild(btn)
      },
    })
    return true
  }

  const SPECS = {
    agents: {
      title: '子代理',
      typeLabel: '子代理',
      icon: I.dshGoal,
      info: (x) => [
        ['类型', '子代理'],
        ['来源', x.src || '—'],
        ['模型', x.model || '—'],
        ['工具', x.tools || '—'],
        ['位置', x.path || '—'],
      ],
    },
    commands: {
      title: '命令',
      typeLabel: '命令',
      icon: I.pen,
      info: (x) => [
        ['类型', '斜杠命令'],
        ['来源', x.src || '—'],
        ['参数提示', x.hint || '—'],
        ['位置', x.path || '—'],
      ],
    },
    hooks: {
      title: '钩子',
      typeLabel: '钩子',
      icon: I.chip,
      info: (x) => [
        ['事件', x.event || '—'],
        ['匹配器', x.matcher || '—'],
        ['命令', x.command || '—'],
        ['超时', x.timeout || '—'],
        ['来源', x.src || '—'],
        ['位置', x.path || '—'],
      ],
    },
    mcp: {
      title: 'MCP',
      typeLabel: 'MCP 服务器',
      icon: I.plug,
      info: (x) => [
        ['类型', 'MCP 服务器'],
        ['传输', x.transport || '—'],
        ['来源', x.src || '—'],
        ['位置', x.path || '—'],
      ],
    },
  }
  const specOf = (kind) => SPECS[kind] || SPECS.agents

  function make(kind) {
    const spec = SPECS[kind]
    return {
      title: () => spec.title,
      searchPlaceholder: () => '搜索' + spec.title + '…',
      actionsHtml: () =>
        '<button class="mgr-act" data-cfg-act="add" title="新建' + esc(spec.title) + '">' + I.dshPlus + '</button>',
      bindActions(body) {
        body.querySelectorAll('[data-cfg-act="add"]').forEach((b) => {
          b.addEventListener('click', () => openForm(kind, null, null))
        })
      },
      gridOpts,
      detail,
      ensure: () => loadMgrData(false),
      retry: () => loadMgrData(true),
      deactivate: () => closeForm(),
    }
  }

  const agentsKind = make('agents')
  const commandsKind = make('commands')
  const hooksKind = make('hooks')
  const mcpKind = make('mcp')

  /* ---------- 表单弹窗 ---------- */
  let MODAL = null
  let EDIT = null   // { kind, key, H }
  let SEQ = 0
  let LAST_H = null // 最近一次网格/详情的宿主接缝（加号新建后据此重渲）

  const EVENTS = ['PreToolUse', 'PostToolUse', 'Notification', 'UserPromptSubmit', 'Stop', 'SubagentStop', 'PreCompact', 'SessionStart', 'SessionEnd']

  function ensureModal() {
    if (MODAL) return MODAL
    MODAL = document.createElement('div')
    MODAL.className = 'mv-mask'
    MODAL.innerHTML = '<div class="mv-modal" role="dialog" aria-modal="true"></div>'
    document.body.appendChild(MODAL)
    MODAL.addEventListener('click', (e) => {
      if (e.target === MODAL) { closeForm(); return }
      if (e.target.closest('[data-cfg-cancel]')) closeForm()
      if (e.target.closest('[data-cfg-submit]')) submitForm()
    })
    MODAL.addEventListener('change', (e) => {
      if (e.target.matches('[data-cfg-transport]')) syncTransport(e.target.value)
    })
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && MODAL.classList.contains('on')) closeForm() })
    return MODAL
  }

  function field(id, label, val, ph, type) {
    const v = esc(val || '')
    if (type === 'textarea') {
      return '<div class="mv-field"><label for="cfg-' + id + '">' + esc(label) + '</label>' +
        '<textarea id="cfg-' + id + '" placeholder="' + esc(ph || '') + '">' + v + '</textarea></div>'
    }
    if (type === 'select') {
      return '<div class="mv-field"><label for="cfg-' + id + '">' + esc(label) + '</label>' +
        '<select id="cfg-' + id + '">' + val + '</select></div>'
    }
    return '<div class="mv-field"><label for="cfg-' + id + '">' + esc(label) + '</label>' +
      '<input id="cfg-' + id + '" value="' + v + '" placeholder="' + esc(ph || '') + '" autocomplete="off" spellcheck="false"></div>'
  }

  function formHtml(kind) {
    const spec = specOf(kind)
    const title = (EDIT && EDIT.key ? '编辑' : '新建') + spec.title
    let body = ''
    if (kind === 'agents') {
      body =
        field('name', '名称', '', '例如 reviewer') +
        field('description', '描述', '', '何时使用这个子代理') +
        '<div class="mv-two">' + field('model', '模型', '', 'inherit / 模型名（可空）') + field('color', '颜色', '', '可空') + '</div>' +
        field('tools', '工具', '', '空格或逗号分隔，* = 全部') +
        field('body', '提示词正文', '', '子代理的系统提示词', 'textarea')
    } else if (kind === 'commands') {
      body =
        field('name', '命令名', '', '例如 review 或 git:commit') +
        field('description', '描述', '', '命令用途') +
        field('hint', '参数提示', '', '可空') +
        field('body', '命令正文', '', '发送给模型的内容', 'textarea')
    } else if (kind === 'hooks') {
      body =
        field('event', '事件', '<option value="">选择事件…</option>' +
          EVENTS.map((e) => '<option value="' + e + '">' + e + '</option>').join(''), '', 'select') +
        field('matcher', '匹配器', '', '例如 Write|Edit（可空）') +
        field('command', '命令', '', '执行的 shell 命令', 'textarea') +
        field('timeout', '超时（秒）', '', '可空')
    } else {
      body =
        field('name', '服务器名', '', '例如 playwright') +
        field('transport', '传输', '<option value="stdio">stdio</option><option value="http">http</option>', '', 'select') +
        '<div data-cfg-stdio>' + field('command', '命令', '', '例如 npx') + field('args', '参数', '', '每行一个', 'textarea') + '</div>' +
        '<div data-cfg-http>' + field('url', 'URL', '', 'https://…') + '</div>' +
        field('env', '环境变量', '', '每行 KEY=VALUE', 'textarea')
    }
    return '<h2>' + esc(title) + '</h2>' + body +
      '<div class="mv-foot"><button class="mv-btn" data-cfg-cancel>取消</button>' +
      '<button class="mv-btn primary" data-cfg-submit>保存</button></div>'
  }

  function setVal(id, v) {
    const el = MODAL.querySelector('[id="cfg-' + id + '"]')
    if (el) el.value = v == null ? '' : String(v)
  }
  function getVal(id) {
    const el = MODAL.querySelector('[id="cfg-' + id + '"]')
    return el ? el.value : ''
  }

  function syncTransport(t) {
    const stdio = MODAL.querySelector('[data-cfg-stdio]')
    const http = MODAL.querySelector('[data-cfg-http]')
    if (stdio) stdio.style.display = t === 'stdio' ? '' : 'none'
    if (http) http.style.display = t === 'http' ? '' : 'none'
  }

  async function openForm(kind, x, H) {
    ensureModal()
    const ctxH = H || LAST_H
    EDIT = { kind, key: x ? x.k : '', H: ctxH }
    SEQ++
    const isEdit = !!(x && x.k)
    MODAL.querySelector('.mv-modal').innerHTML = formHtml(kind)
    const nameEl = MODAL.querySelector('[id="cfg-name"]')
    if (nameEl && isEdit && kind === 'commands') {
      nameEl.disabled = true
      nameEl.title = '命令名由文件路径决定'
    }
    if (isEdit) {
      setVal('name', x.n)
      setVal('description', x.d === '暂无描述' ? '' : x.d)
      if (kind === 'hooks') {
        setVal('event', x.event || '')
        setVal('matcher', x.matcher || '')
        setVal('command', x.command || '')
        setVal('timeout', x.timeout || '')
      } else if (kind === 'mcp') {
        setVal('transport', x.transport === 'http' ? 'http' : 'stdio')
        syncTransport(getVal('transport'))
      } else {
        setVal('model', x.model || '')
        setVal('color', x.color || '')
        setVal('tools', x.tools || '')
        setVal('hint', x.hint || '')
      }
    }
    if (kind === 'mcp') syncTransport(getVal('transport') || 'stdio')
    MODAL.classList.add('on')
    const focus = MODAL.querySelector('[id="cfg-name"]') || MODAL.querySelector('[id="cfg-event"]')
    if (focus && !focus.disabled) setTimeout(() => focus.focus(), 30)
    if (!isEdit) return
    const seq = SEQ
    try {
      const res = await fetch(apiUrl('/gateway/config/item?kind=' + encodeURIComponent(kind) +
        '&key=' + encodeURIComponent(x.k) + '&label=' + encodeURIComponent(state.workProj || '')))
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || ('HTTP ' + res.status))
      if (seq !== SEQ || !MODAL.classList.contains('on')) return
      const it = d.item || {}
      if (kind === 'agents' || kind === 'commands') {
        setVal('body', it.body || '')
        if (kind === 'agents') setVal('name', it.n || x.n)
      } else if (kind === 'mcp') {
        setVal('command', it.command || '')
        setVal('args', Array.isArray(it.args) ? it.args.join('\n') : '')
        setVal('url', it.url || '')
        setVal('env', it.env && typeof it.env === 'object'
          ? Object.entries(it.env).map(([k, v]) => k + '=' + v).join('\n') : '')
      }
    } catch (e) {
      toast('读取配置失败：' + (e.message || e))
    }
  }

  function closeForm() {
    SEQ++
    EDIT = null
    if (MODAL) MODAL.classList.remove('on')
  }

  function collect(kind) {
    if (kind === 'hooks') {
      return {
        event: getVal('event'), matcher: getVal('matcher'), command: getVal('command'), timeout: getVal('timeout'),
      }
    }
    if (kind === 'mcp') {
      return {
        name: getVal('name'), transport: getVal('transport'), command: getVal('command'),
        args: getVal('args'), url: getVal('url'), env: getVal('env'),
      }
    }
    if (kind === 'commands') {
      return { name: getVal('name'), description: getVal('description'), hint: getVal('hint'), body: getVal('body') }
    }
    return {
      name: getVal('name'), description: getVal('description'), model: getVal('model'),
      tools: getVal('tools'), color: getVal('color'), body: getVal('body'),
    }
  }

  async function submitForm() {
    if (!EDIT) return
    const { kind, key, H } = EDIT
    const fields = collect(kind)
    if (kind === 'agents' && (!fields.name.trim() || !fields.description.trim())) { toast('名称与描述必填'); return }
    if (kind === 'commands' && !fields.name.trim()) { toast('命令名必填'); return }
    if (kind === 'hooks' && (!fields.event || !fields.command.trim())) { toast('事件与命令必填'); return }
    if (kind === 'mcp' && !fields.name.trim()) { toast('服务器名必填'); return }
    const btn = MODAL.querySelector('[data-cfg-submit]')
    if (btn) { btn.disabled = true; btn.textContent = '保存中…' }
    try {
      const res = await fetch(apiUrl('/gateway/config/save'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, key, label: state.workProj || '', fields }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || ('HTTP ' + res.status))
      closeForm()
      toast('已保存' + specOf(kind).title)
      await loadMgrData(true)
      if (H) { if (key) H.back(); else H.rerender() }
    } catch (e) {
      toast('保存失败：' + (e.message || e))
      if (btn) { btn.disabled = false; btn.textContent = '保存' }
    }
  }

  return { agentsKind, commandsKind, hooksKind, mcpKind }
  })()

  const { agentsKind, commandsKind, hooksKind, mcpKind } = configKind

export {
  agentsKind,
  commandsKind,
  hooksKind,
  mcpKind,
}
