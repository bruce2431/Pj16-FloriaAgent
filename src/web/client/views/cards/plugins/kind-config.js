// 插件卡 · 子代理 / 命令 / 钩子 / MCP / 定时任务 类
// 五类同构：列表 + 详情 + 表单新建/编辑；定时任务另支持删除。数据源 = MGR[kind].personal，
// 落盘到 <项目根>/.claude/scheduled_tasks.json（含该项目的 durable 定时任务）。

import { MgrUI } from '../../../core/mgr-ui.js'
import { I } from '../../../core/icons.js'
import { esc, toast, glassDialog } from '../../../core/util.js'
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
    if (kind === 'cron') return String(x.k).startsWith('.claude/scheduled_tasks.json#')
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
        if (kind !== 'cron') return
        const del = document.createElement('button')
        del.className = 'mgr-act'
        del.type = 'button'
        del.title = '删除'
        del.dataset.cfgDel = '1'
        del.innerHTML = I.dshTrash
        del.addEventListener('click', () => removeCron(x, H))
        hd.appendChild(del)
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
    cron: {
      title: '定时任务',
      typeLabel: '定时任务',
      icon: I.dshGauge,
      info: (x) => [
        ['表达式', x.cron || '—'],
        ['下次触发', fmtCronTime(x.nextAt)],
        ['触发方式', (x.recurring ? '重复' : '单次') + (x.permanent ? ' · 内置常驻' : '')],
        ['上次触发', fmtCronTime(x.lastFiredAt)],
        ['创建时间', fmtCronTime(x.createdAt)],
        ['来源', x.src || '—'],
        ['位置', x.path || '—'],
      ],
    },
  }
  const specOf = (kind) => SPECS[kind] || SPECS.agents

  function fmtCronTime(iso) {
    if (!iso) return '—'
    const d = new Date(iso)
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString()
  }

  // 删除定时任务：确认弹窗 → POST /gateway/config/delete → 重拉清单并退回列表。
  async function removeCron(x, H) {
    const label = x.n || x.id
    let confirmed = false
    await new Promise((resolve) => {
      let done = false
      const finish = (v) => {
        if (done) return
        done = true
        resolve(v)
      }
      const body = document.createElement('div')
      body.className = 'fgd-stack'
      const text = document.createElement('p')
      text.className = 'fgd-text'
      text.textContent = '删除定时任务「' + label + '」？'
      body.appendChild(text)
      glassDialog().open({
        title: '删除定时任务',
        body,
        actions: [
          { label: '取消', variant: 'quiet', value: 'cancel' },
          { label: '删除', variant: 'solid', value: 'ok' },
        ],
        onClose: (d) => {
          confirmed = !!d && d.returnValue === 'ok'
          finish()
        },
      })
    })
    if (!confirmed) return
    try {
      const res = await fetch(apiUrl('/gateway/config/delete'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'cron', key: x.k, label: state.workProj || '' }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || ('HTTP ' + res.status))
      await loadMgrData(true)
      if (H) H.back()
    } catch (e) {
      toast('删除失败：' + (e.message || e))
    }
  }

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
  const cronKind = make('cron')

  /* ---------- 表单弹窗（液态玻璃壳） ---------- */
  let FORM = null   // { ctrl, body }
  let EDIT = null   // { kind, key, H }
  let SEQ = 0
  let LAST_H = null // 最近一次网格/详情的宿主接缝（加号新建后据此重渲）

  const EVENTS = ['PreToolUse', 'PostToolUse', 'Notification', 'UserPromptSubmit', 'Stop', 'SubagentStop', 'PreCompact', 'SessionStart', 'SessionEnd']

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

  function formFieldsHtml(kind) {
    if (kind === 'agents') {
      return (
        field('name', '名称', '', '例如 reviewer') +
        field('description', '描述', '', '何时使用这个子代理') +
        '<div class="mv-two">' + field('model', '模型', '', 'inherit / 模型名（可空）') + field('color', '颜色', '', '可空') + '</div>' +
        field('tools', '工具', '', '空格或逗号分隔，* = 全部') +
        field('body', '提示词正文', '', '子代理的系统提示词', 'textarea')
      )
    }
    if (kind === 'commands') {
      return (
        field('name', '命令名', '', '例如 review 或 git:commit') +
        field('description', '描述', '', '命令用途') +
        field('hint', '参数提示', '', '可空') +
        field('body', '命令正文', '', '发送给模型的内容', 'textarea')
      )
    }
    if (kind === 'hooks') {
      return (
        field('event', '事件', '<option value="">选择事件…</option>' +
          EVENTS.map((e) => '<option value="' + e + '">' + e + '</option>').join(''), '', 'select') +
        field('matcher', '匹配器', '', '例如 Write|Edit（可空）') +
        field('command', '命令', '', '执行的 shell 命令', 'textarea') +
        field('timeout', '超时（秒）', '', '可空')
      )
    }
    if (kind === 'cron') {
      return (
        field('cron', 'cron 表达式', '', '5 字段：分 时 日 月 周，例如 0 9 * * 1-5') +
        field('recurring', '触发方式', '<option value="1">重复</option><option value="0">单次</option>', '', 'select') +
        field('prompt', '提示词', '', '到点后发给模型的指令', 'textarea')
      )
    }
    return (
      field('name', '服务器名', '', '例如 playwright') +
      field('transport', '传输', '<option value="stdio">stdio</option><option value="http">http</option>', '', 'select') +
      '<div data-cfg-stdio>' + field('command', '命令', '', '例如 npx') + field('args', '参数', '', '每行一个', 'textarea') + '</div>' +
      '<div data-cfg-http>' + field('url', 'URL', '', 'https://…') + '</div>' +
      field('env', '环境变量', '', '每行 KEY=VALUE', 'textarea')
    )
  }

  function setVal(id, v) {
    const el = FORM && FORM.body.querySelector('[id="cfg-' + id + '"]')
    if (el) el.value = v == null ? '' : String(v)
  }
  function getVal(id) {
    const el = FORM && FORM.body.querySelector('[id="cfg-' + id + '"]')
    return el ? el.value : ''
  }

  function syncTransport(t) {
    if (!FORM) return
    const stdio = FORM.body.querySelector('[data-cfg-stdio]')
    const http = FORM.body.querySelector('[data-cfg-http]')
    if (stdio) stdio.style.display = t === 'stdio' ? '' : 'none'
    if (http) http.style.display = t === 'http' ? '' : 'none'
  }

  async function openForm(kind, x, H) {
    closeForm()
    const ctxH = H || LAST_H
    EDIT = { kind, key: x ? x.k : '', H: ctxH }
    SEQ++
    const isEdit = !!(x && x.k)
    const body = document.createElement('div')
    body.className = 'mv-form'
    body.innerHTML = formFieldsHtml(kind)
    body.addEventListener('change', (e) => {
      if (e.target.matches('[data-cfg-transport]')) syncTransport(e.target.value)
    })
    const spec = specOf(kind)
    let ctrl = null
    ctrl = glassDialog().open({
      title: (isEdit ? '编辑' : '新建') + spec.title,
      body,
      className: 'w-[min(36rem,calc(100vw-2rem))]!',
      bodyClassName: 'mv-form-host min-h-0 overflow-y-auto',
      actions: [
        { label: '取消', variant: 'quiet', value: 'cancel' },
        { label: '保存', variant: 'solid', value: 'save', run: () => submitForm(seq) },
      ],
      onClose: () => {
        if (FORM && FORM.ctrl === ctrl) {
          FORM = null
          EDIT = null
        }
      },
    })
    const seq = SEQ
    FORM = { ctrl, body }
    const nameEl = body.querySelector('[id="cfg-name"]')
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
      } else if (kind === 'cron') {
        setVal('cron', x.cron || '')
        setVal('recurring', x.recurring ? '1' : '0')
        setVal('prompt', x.prompt || '')
      } else {
        setVal('model', x.model || '')
        setVal('color', x.color || '')
        setVal('tools', x.tools || '')
        setVal('hint', x.hint || '')
      }
    }
    if (kind === 'mcp') syncTransport(getVal('transport') || 'stdio')
    const focus = body.querySelector('[id="cfg-name"]') || body.querySelector('[id="cfg-event"]')
    if (focus && !focus.disabled) setTimeout(() => focus.focus(), 30)
    if (!isEdit) return
    try {
      const res = await fetch(apiUrl('/gateway/config/item?kind=' + encodeURIComponent(kind) +
        '&key=' + encodeURIComponent(x.k) + '&label=' + encodeURIComponent(state.workProj || '')))
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || ('HTTP ' + res.status))
      if (seq !== SEQ || !FORM || FORM.body !== body) return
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
    if (FORM) {
      const f = FORM
      FORM = null
      f.ctrl.close('cancel')
    }
  }

  function collect(kind) {
    if (kind === 'cron') {
      return { cron: getVal('cron'), prompt: getVal('prompt'), recurring: getVal('recurring') === '1' }
    }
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

  async function submitForm(seq) {
    if (!EDIT) return
    if (seq !== undefined && seq !== SEQ) return
    const { kind, key, H } = EDIT
    const fields = collect(kind)
    const fail = (msg) => { toast(msg); return Promise.reject(new Error(msg)) }
    if (kind === 'agents' && (!fields.name.trim() || !fields.description.trim())) return fail('名称与描述必填')
    if (kind === 'commands' && !fields.name.trim()) return fail('命令名必填')
    if (kind === 'cron' && (!fields.cron.trim() || !fields.prompt.trim())) return fail('cron 表达式与提示词必填')
    if (kind === 'hooks' && (!fields.event || !fields.command.trim())) return fail('事件与命令必填')
    if (kind === 'mcp' && !fields.name.trim()) return fail('服务器名必填')
    try {
      const res = await fetch(apiUrl('/gateway/config/save'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, key, label: state.workProj || '', fields }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || ('HTTP ' + res.status))
      closeForm()
      await loadMgrData(true)
      if (H) { if (key) H.back(); else H.rerender() }
    } catch (e) {
      toast('保存失败：' + (e.message || e))
      throw e
    }
  }

  return { agentsKind, commandsKind, hooksKind, mcpKind, cronKind }
  })()

  const { agentsKind, commandsKind, hooksKind, mcpKind, cronKind } = configKind

export {
  agentsKind,
  commandsKind,
  hooksKind,
  mcpKind,
  cronKind,
}
