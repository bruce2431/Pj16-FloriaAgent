// Floria 引擎驱动库：moli CDP 控制面 + ego 风格页面操作（页面模型/快照/元素引用/输入/截图/推帧）。
// 导出：createEngine(options) / createDriver(options) / default(options)
// options: { exePath?, port?, profileDir?, cdpUrl?, logger?, pid? }
//   exePath/profileDir 由宿主（SubPj6）管理进程时仅作记录；驱动只连 CDP。
// 返回对象：{ call(cmd, args) -> Promise<{ok:true,result}|{ok:false,error:{code,message}}>, dispose() }
// 契约全文：SubPj5-Floria微型浏览器/20261220212507-无头引擎选型与方案/方案.md 第 3 节。
import { CdpClient, CdpError } from './cdp.mjs';
import { PAGE_HELPERS } from './page-scripts.mjs';

const VERSION = '1.0.0';
const DEFAULT_VIEWPORT = { width: 1280, height: 720, dpr: 1 };
const MAX_INVALIDATED_REFS = 10000;
const MAX_SUPERSEDED_REFS = 500;
const ALLOWED_URL_RE = /^(https?:|about:blank)/i;

const KEY_TABLE = {
  Enter: { key: 'Enter', code: 'Enter', text: '\r', vk: 13 },
  Tab: { key: 'Tab', code: 'Tab', text: '\t', vk: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  End: { key: 'End', code: 'End', vk: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  ' ': { key: ' ', code: 'Space', text: ' ', vk: 32 },
  Space: { key: ' ', code: 'Space', text: ' ', vk: 32 },
};

class ToolError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'ToolError';
    this.code = code;
  }
}

const ok = (result) => ({ ok: true, result });
const fail = (code, message) => ({ ok: false, error: { code: String(code || 'E_INTERNAL'), message: String(message || code || '引擎错误') } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function modifiersMask(value) {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return value;
  const list = Array.isArray(value) ? value : String(value).split(/[+,\s]+/);
  let mask = 0;
  for (const raw of list) {
    const name = String(raw).trim().toLowerCase();
    if (!name || name === 'none') continue;
    if (name === 'alt') mask |= 1;
    else if (name === 'control' || name === 'ctrl') mask |= 2;
    else if (name === 'meta' || name === 'cmd' || name === 'command') mask |= 4;
    else if (name === 'shift') mask |= 8;
  }
  return mask;
}

class RefRegistry {
  constructor() {
    this.nextRef = 1;
    this.refs = new Map();
  }

  invalidateAll() {
    for (const ref of this.refs.values()) ref.active = false;
    this.#trim();
  }

  register({ documentId, uid, role, name, frameProvenance }) {
    for (const ref of this.refs.values()) {
      if (ref.documentId === documentId && ref.uid === uid) {
        ref.active = true;
        ref.role = role;
        ref.name = name;
        ref.frameProvenance = frameProvenance;
        return ref.refId;
      }
    }
    const refId = String(this.nextRef++);
    this.refs.set(refId, { refId, uid, documentId, role, name, frameProvenance, active: true });
    this.#trim();
    return refId;
  }

  resolve(refId) {
    const ref = this.refs.get(String(refId));
    if (!ref) return { error: 'E_TARGET_NOT_FOUND' };
    if (!ref.active) return { error: 'E_STALE_REF' };
    return ref;
  }

  #trim() {
    let inactive = 0;
    let superseded = 0;
    for (const ref of this.refs.values()) {
      if (ref.active) continue;
      inactive++;
      if (ref.documentId !== this.currentDocumentId) superseded++;
    }
    if (inactive <= MAX_INVALIDATED_REFS && superseded <= MAX_SUPERSEDED_REFS) return;
    let toDrop = inactive - MAX_INVALIDATED_REFS;
    if (toDrop < 0) toDrop = 0;
    let dropSuperseded = superseded - MAX_SUPERSEDED_REFS;
    for (const [refId, ref] of this.refs) {
      if (ref.active) continue;
      if (toDrop > 0) {
        this.refs.delete(refId);
        toDrop--;
        continue;
      }
      if (dropSuperseded > 0 && ref.documentId !== this.currentDocumentId) {
        this.refs.delete(refId);
        dropSuperseded--;
      }
    }
  }
}

class Driver {
  constructor(options = {}) {
    this.options = options || {};
    this.logger = this.options.logger || null;
    this.host = '127.0.0.1';
    this.port = Number(this.options.port) || 9222;
    this.cdpUrl = this.options.cdpUrl || `ws://${this.host}:${this.port}/devtools/browser`;
    this.version = 'moli';
    this.cdp = null;
    this.tabs = new Map();
    this.activeTabId = '';
    this.nextTab = 1;
    this.waiters = new Set();
    this.disposed = false;
    this.cdpReady = false;
  }

  async init() {
    if (!this.options.cdpUrl) {
      try {
        const res = await fetch(`http://${this.host}:${this.port}/json/version`, { signal: AbortSignal.timeout(3000) });
        if (res.ok) {
          const info = await res.json();
          if (info && info.webSocketDebuggerUrl) this.cdpUrl = String(info.webSocketDebuggerUrl);
          if (info && info.Browser) this.version = String(info.Browser);
        }
      } catch { /* 回退默认 WS 地址 */ }
    } else {
      try {
        const res = await fetch(`http://${this.host}:${this.port}/json/version`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) {
          const info = await res.json();
          if (info && info.Browser) this.version = String(info.Browser);
        }
      } catch { /* ignore */ }
    }
    this.cdp = new CdpClient({ wsUrl: this.cdpUrl });
    await this.cdp.connect();
    this.cdp.onEvent((msg) => this.#onEvent(msg));
    this.cdpReady = true;
    return this;
  }

  async dispose() {
    this.disposed = true;
    if (this.cdp) { try { this.cdp.close(); } catch { /* ignore */ } }
    this.waiters.clear();
  }

  async call(cmd, args = {}) {
    const name = String(cmd || '').trim();
    if (!name) return fail('E_INTERNAL', '缺少命令名');
    const input = args && typeof args === 'object' ? args : {};
    if (this.disposed) return fail('E_ENGINE_DOWN', '驱动已释放');
    try {
      if (!this.cdp || !this.cdp.isOpen()) {
        this.cdpReady = false;
        try {
          if (!this.cdp) this.cdp = new CdpClient({ wsUrl: this.cdpUrl });
          await this.cdp.connect();
          this.cdp.onEvent((msg) => this.#onEvent(msg));
          this.cdpReady = true;
        } catch (error) {
          throw new ToolError('E_ENGINE_DOWN', `CDP 连接失败：${error?.message || error}`);
        }
      }
      const handler = this.#handlers[name];
      if (!handler) return fail('E_INTERNAL', `未注册的命令 ${name}`);
      const result = await handler.call(this, input);
      return ok(result);
    } catch (error) {
      if (error instanceof ToolError || error instanceof CdpError) {
        return fail(error.code || 'E_INTERNAL', error.message);
      }
      return fail('E_INTERNAL', String((error && error.message) || error));
    }
  }

  // ---------------- 事件与等待 ----------------

  #onEvent(msg) {
    const sessionId = msg.sessionId;
    let tab = null;
    for (const candidate of this.tabs.values()) {
      if (candidate.sessionId === sessionId) { tab = candidate; break; }
    }
    const method = msg.method;
    const params = msg.params || {};
    if (tab) {
      if (method === 'Page.frameNavigated' && params.frame && params.frame.parentId === undefined) {
        tab.url = params.frame.url || tab.url;
        if (params.frame.loaderId) tab.loaderId = String(params.frame.loaderId);
        tab.docSeq += 1;
        tab.refs.invalidateAll();
        tab.lastFrameData = '';
        if (params.frame.url && /^chrome-error:/.test(params.frame.url)) {
          tab.error = { code: 'E_NAV_FAILED', message: '页面加载失败' };
        }
      } else if (method === 'Page.frameStartedLoading') {
        tab.loading = true;
      } else if (method === 'Page.frameStoppedLoading' || method === 'Page.loadEventFired') {
        tab.loading = false;
      } else if (method === 'Page.javascriptDialogOpening') {
        tab.dialog = { type: params.type || 'alert', message: params.message || '', defaultPrompt: params.defaultPrompt || '' };
      } else if (method === 'Page.javascriptDialogClosed') {
        tab.dialog = null;
      }
    }
    for (const waiter of [...this.waiters]) {
      if (waiter.sessionId === sessionId && waiter.method === method) {
        this.waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(params);
      }
    }
  }

  #waitEvent(sessionId, method, timeoutMs = 15000) {
    return new Promise((resolve) => {
      const waiter = {
        sessionId, method, resolve,
        timer: setTimeout(() => { this.waiters.delete(waiter); resolve(null); }, timeoutMs),
      };
      this.waiters.add(waiter);
    });
  }

  #docId(tab) {
    return `${tab.loaderId || 'L0'}:${tab.docSeq}`;
  }

  // ---------------- 页面求值 ----------------

  async #send(method, params = {}, sessionId, timeoutMs) {
    try {
      return await this.cdp.send(method, params, sessionId, timeoutMs ? { timeoutMs } : undefined);
    } catch (error) {
      if (error instanceof CdpError) throw error;
      throw new ToolError('E_ENGINE_DOWN', String(error?.message || error));
    }
  }

  async #evalRaw(tab, body, { timeoutMs = 15000, awaitPromise = true } = {}) {
    const expression = `(function(){${PAGE_HELPERS}\nreturn (${body});\n})()`;
    let res;
    try {
      res = await this.#send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise, userGesture: true }, tab.sessionId, timeoutMs);
    } catch (error) {
      if (error instanceof CdpError && error.code === 'E_TIMEOUT') throw new ToolError('E_TIMEOUT', error.message);
      throw error;
    }
    if (res && res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || '页面脚本异常';
      throw new ToolError('E_INTERNAL', String(desc).split('\n')[0]);
    }
    return res && res.result ? res.result.value : undefined;
  }

  async #evalJson(tab, body, options) {
    const value = await this.#evalRaw(tab, body, options);
    let parsed = value;
    if (typeof value === 'string') {
      try { parsed = JSON.parse(value); } catch { throw new ToolError('E_INTERNAL', '页面返回无法解析'); }
    }
    if (parsed && typeof parsed === 'object' && parsed.error) {
      throw new ToolError(String(parsed.error), String(parsed.message || parsed.error));
    }
    return parsed;
  }

  // ---------------- 标签页 ----------------

  #getTab(args) {
    const tabId = args && args.tabId != null ? String(args.tabId) : '';
    const tab = tabId ? this.tabs.get(tabId) : (this.activeTabId ? this.tabs.get(this.activeTabId) : null);
    if (!tab) throw new ToolError('E_NO_TAB', tabId ? `标签页不存在：${tabId}` : '没有打开的标签页');
    return tab;
  }

  #tabView(tab) {
    const view = {
      tabId: tab.tabId,
      label: tab.label,
      space: tab.space || 'default',
      url: tab.url || '',
      title: tab.title || '',
      loading: !!tab.loading,
      canGoBack: this.#canGoBack(tab),
      canGoForward: this.#canGoForward(tab),
      active: tab.tabId === this.activeTabId,
      viewport: { width: tab.viewport.width, height: tab.viewport.height, dpr: tab.viewport.dpr },
    };
    if (tab.error) view.error = { code: tab.error.code, message: tab.error.message };
    if (tab.activity) view.activity = tab.activity;
    return view;
  }

  #canGoBack(tab) {
    const entries = tab.history || [];
    const idx = tab.historyIndex;
    if (idx == null || idx < 0) return false;
    for (let i = idx - 1; i >= 0; i--) {
      if (entries[i] && entries[i].url && entries[i].url !== 'about:blank') return true;
    }
    return false;
  }

  #canGoForward(tab) {
    const entries = tab.history || [];
    const idx = tab.historyIndex;
    if (idx == null || idx < 0) return false;
    for (let i = idx + 1; i < entries.length; i++) {
      if (entries[i] && entries[i].url && entries[i].url !== 'about:blank') return true;
    }
    return false;
  }

  async #syncHistory(tab) {
    if (!tab.historySupported) return;
    try {
      const res = await this.#send('Page.getNavigationHistory', {}, tab.sessionId, 4000);
      if (res && Array.isArray(res.entries)) {
        tab.history = res.entries;
        tab.historyIndex = typeof res.currentIndex === 'number' ? res.currentIndex : res.entries.length - 1;
      }
    } catch {
      tab.historySupported = false;
    }
  }

  async #refreshTab(tab, { history = true } = {}) {
    let info = null;
    try { info = await this.#evalJson(tab, 'floriaStateInfo()', { timeoutMs: 5000 }); } catch { info = null; }
    if (info) {
      if (info.url) tab.url = String(info.url);
      tab.title = String(info.title || '');
      if (info.ready === 'complete') tab.loading = false;
      if (/^chrome-error:/.test(String(info.url || ''))) {
        tab.error = { code: 'E_NAV_FAILED', message: '页面加载失败' };
      }
    }
    if (history) await this.#syncHistory(tab);
  }

  async #adoptTarget(targetId, { label, space, attach = true } = {}) {
    if (this.tabs.has(targetId)) return this.tabs.get(targetId);
    const attached = await this.#send('Target.attachToTarget', { targetId, flatten: true });
    if (!attached || !attached.sessionId) return null;
    const n = this.nextTab++;
    const sessionId = attached.sessionId;
    const tab = {
      tabId: `t${n}`,
      label: label || `p${n}`,
      space: space ? String(space) : 'default',
      targetId,
      sessionId,
      url: 'about:blank',
      title: '',
      loading: false,
      error: undefined,
      viewport: { ...DEFAULT_VIEWPORT },
      loaderId: '',
      docSeq: 0,
      refs: new RefRegistry(),
      history: [],
      historyIndex: -1,
      historySupported: true,
      dialog: null,
      lastFrameData: '',
      frameSeq: 0,
    };
    tab.refs.currentDocumentId = this.#docId(tab);
    this.tabs.set(tab.tabId, tab);
    this.targetToTab = this.targetToTab || new Map();
    this.targetToTab.set(targetId, tab.tabId);
    if (!this.activeTabId) this.activeTabId = tab.tabId;
    if (attach) {
      for (const method of ['Page.enable', 'Runtime.enable', 'Network.enable', 'Log.enable']) {
        try { await this.#send(method, {}, sessionId, 5000); } catch { /* 域不可用不阻断 */ }
      }
      try { await this.#setViewport(tab, tab.viewport); } catch { /* ignore */ }
      await this.#syncHistory(tab);
    }
    return tab;
  }

  async #setViewport(tab, viewport) {
    const width = Math.min(4096, Math.max(1, Math.round(Number(viewport.width) || DEFAULT_VIEWPORT.width)));
    const height = Math.min(4096, Math.max(1, Math.round(Number(viewport.height) || DEFAULT_VIEWPORT.height)));
    const dpr = Math.min(3, Math.max(0.5, Number(viewport.dpr) || 1));
    await this.#send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false }, tab.sessionId, 6000);
    tab.viewport = { width, height, dpr };
    tab.lastFrameData = '';
    tab.frameSeq += 1;
    return tab.viewport;
  }

  async #navigate(tab, url, timeoutMs = 15000) {
    const target = String(url || '').trim();
    if (!target) throw new ToolError('E_NOT_ALLOWED', '缺少导航地址');
    if (!ALLOWED_URL_RE.test(target)) throw new ToolError('E_NOT_ALLOWED', `只允许 http/https/about:blank：${target}`);
    tab.error = undefined;
    tab.loading = true;
    const waiter = this.#waitEvent(tab.sessionId, 'Page.loadEventFired', timeoutMs);
    const res = await this.#send('Page.navigate', { url: target }, tab.sessionId, timeoutMs + 2000);
    if (res && res.errorText) {
      tab.loading = false;
      tab.error = { code: 'E_NAV_FAILED', message: String(res.errorText) };
      throw new ToolError('E_NAV_FAILED', String(res.errorText));
    }
    const loaded = await waiter;
    tab.loading = !loaded ? tab.loading : false;
    await sleep(60);
    await this.#refreshTab(tab);
    if (tab.error && tab.error.code === 'E_NAV_FAILED') throw new ToolError('E_NAV_FAILED', tab.error.message);
    return { url: tab.url, title: tab.title, status: loaded ? 'load' : 'timeout' };
  }

  // AI 操控活动：驱动在 agent 操作时记录最近动作（序号/时间/类型/坐标/标签），经 page.state 的 tab.activity 下发，
  // 供渲染端画 Agent 光标与接管特效；渲染端自身的 page.state/page.frame 轮询不触发。
  #markActivity(tab, info = {}) {
    if (!tab) return;
    this.activitySeq = (this.activitySeq || 0) + 1;
    const activity = { seq: this.activitySeq, ts: Date.now(), kind: String(info.kind || '') };
    if (Number.isFinite(info.x)) activity.x = Math.round(info.x);
    if (Number.isFinite(info.y)) activity.y = Math.round(info.y);
    if (info.label) activity.label = String(info.label);
    tab.activity = activity;
  }

  // ---------------- 目标解析 ----------------

  // 解析目标并给出屏幕坐标；元素在视口外先滚动，再刷新布局（moli --lazy 几何按发布快照读）。
  async #actionPoint(tab, effective) {
    for (let i = 0; i < 3; i++) {
      const sc = await this.#evalJson(tab, `floriaScrollTarget(${JSON.stringify(effective)})`);
      if (!sc || !sc.scrolled) break;
      try { await this.#send('Page.captureScreenshot', { format: 'jpeg', quality: 10 }, tab.sessionId, 5000); } catch { /* ignore */ }
    }
    return await this.#evalJson(tab, `floriaActionPoint(${JSON.stringify(effective)})`);
  }

  #effectiveTarget(tab, target) {
    if (target === undefined || target === null || String(target).trim() === '') {
      throw new ToolError('E_TARGET_NOT_FOUND', '缺少 target');
    }
    const raw = String(target).trim();
    let refId = null;
    const m1 = raw.match(/^@(.+)$/);
    const m2 = raw.match(/^ref=(.+)$/i);
    if (m1) refId = m1[1].trim();
    else if (m2) refId = m2[1].trim();
    if (refId !== null) {
      const ref = tab.refs.resolve(refId);
      if (ref.error === 'E_STALE_REF') throw new ToolError('E_STALE_REF', '引用已失效，请重新快照');
      if (ref.error) throw new ToolError('E_TARGET_NOT_FOUND', `未找到引用：${refId}`);
      if (ref.documentId !== this.#docId(tab)) {
        tab.refs.invalidateAll();
        throw new ToolError('E_STALE_REF', '引用已失效，请重新快照');
      }
      return '@' + ref.uid;
    }
    return raw;
  }

  // ---------------- 输入 ----------------

  async #mouse(tab, type, x, y, { button = 'left', clickCount = 1, modifiers = 0, deltaX, deltaY } = {}) {
    const params = { type, x: Number(x) || 0, y: Number(y) || 0 };
    if (type === 'mouseMoved') {
      params.button = 'none';
    } else if (type === 'mouseWheel') {
      params.deltaX = Number(deltaX) || 0;
      params.deltaY = Number(deltaY) || 0;
    } else {
      params.button = button || 'left';
      params.clickCount = clickCount || 1;
    }
    if (modifiers) params.modifiers = modifiers;
    await this.#send('Input.dispatchMouseEvent', params, tab.sessionId, 8000);
  }

  #keySpec(rawKey) {
    const key = String(rawKey ?? '');
    if (KEY_TABLE[key]) return KEY_TABLE[key];
    if (key.length === 1) {
      const upper = key.toUpperCase();
      const isLetter = /^[A-Za-z]$/.test(key);
      const isDigit = /^[0-9]$/.test(key);
      return {
        key,
        code: isLetter ? `Key${upper}` : isDigit ? `Digit${key}` : '',
        text: key,
        vk: isLetter ? upper.charCodeAt(0) : isDigit ? key.charCodeAt(0) : 0,
      };
    }
    return { key, code: key, vk: 0 };
  }

  // 解析组合键（Playwright 语法）："Control+a"、"Shift+Tab"、"ControlOrMeta+Enter"。
  #parseKey(rawKey, explicitModifiers = 0) {
    const raw = String(rawKey ?? '');
    let modifiers = explicitModifiers || 0;
    let key = raw;
    if (raw.length > 1 && raw.includes('+') && !KEY_TABLE[raw]) {
      const parts = raw.split('+');
      const base = parts.pop();
      if (base !== '') key = base;
      for (const part of parts) {
        const name = part.trim().toLowerCase();
        if (name === 'controlormeta') modifiers |= process.platform === 'darwin' ? 4 : 2;
        else modifiers |= modifiersMask(name);
      }
    }
    if ((modifiers & 8) && key.length === 1) key = key.toUpperCase();
    return { key, modifiers };
  }

  async #dispatchKey(tab, type, rawKey, modifiers = 0) {
    const parsed = this.#parseKey(rawKey, modifiers);
    const spec = this.#keySpec(parsed.key);
    const params = { type, key: spec.key, code: spec.code || undefined, modifiers: parsed.modifiers };
    if (type === 'keyDown') {
      // 带 Ctrl/Meta/Alt 的组合键不附 text，避免插入控制字符；Shift 保留文本。
      if (spec.text && !(parsed.modifiers & (1 | 2 | 4))) params.text = spec.text;
      if (spec.vk) {
        params.windowsVirtualKeyCode = spec.vk;
        params.nativeVirtualKeyCode = spec.vk;
      }
    }
    await this.#send('Input.dispatchKeyEvent', params, tab.sessionId, 8000);
  }

  // 带对话框保护的鼠标派发：页面 alert/confirm/prompt 打开时 Input 命令会挂起到对话框关闭，
  // 这里短超时收口并借 javascriptDialogOpening 事件判定，让 click 回执能带回 dialog。
  async #mouseGuarded(tab, params, timeoutMs = 2500) {
    try {
      await this.#send('Input.dispatchMouseEvent', params, tab.sessionId, timeoutMs);
      return { dialogOpened: false };
    } catch (error) {
      if (error && error.code === 'E_TIMEOUT') {
        // 事件可能晚几毫秒到达
        for (let i = 0; i < 10 && !tab.dialog; i++) await sleep(30);
        if (tab.dialog) return { dialogOpened: true };
      }
      throw error;
    }
  }

  // ---------------- 命令表 ----------------

  #handlers = {
    async state() {
      return {
        engine: { version: this.version, pid: Number(this.options.pid) || 0, port: this.port, ready: this.cdpReady },
        tabs: [...this.tabs.values()].map((tab) => this.#tabView(tab)),
        activeTabId: this.activeTabId || null,
      };
    },

    async 'tab.list'() {
      return { tabs: [...this.tabs.values()].map((tab) => this.#tabView(tab)), activeTabId: this.activeTabId || null };
    },

    async 'tab.create'(args) {
      const url = args.url ? String(args.url) : 'about:blank';
      if (url !== 'about:blank' && !ALLOWED_URL_RE.test(url)) throw new ToolError('E_NOT_ALLOWED', `只允许 http/https/about:blank：${url}`);
      const created = await this.#send('Target.createTarget', { url: 'about:blank' });
      if (!created || !created.targetId) throw new ToolError('E_INTERNAL', 'engine 未返回 targetId');
      const tab = await this.#adoptTarget(created.targetId, { label: args.label, space: args.space });
      if (!tab) throw new ToolError('E_INTERNAL', '引擎 target 挂载失败');
      if (typeof args.label === 'string' && args.label) tab.label = args.label;
      if (typeof args.space === 'string' && args.space) tab.space = args.space;
      this.activeTabId = tab.tabId;
      if (url !== 'about:blank') {
        await this.#navigate(tab, url);
      } else {
        await this.#refreshTab(tab);
      }
      return { tab: this.#tabView(tab) };
    },

    async 'tab.close'(args) {
      const tab = this.#getTab(args);
      this.tabs.delete(tab.tabId);
      if (this.targetToTab) this.targetToTab.delete(tab.targetId);
      if (this.activeTabId === tab.tabId) {
        this.activeTabId = this.tabs.size ? [...this.tabs.keys()][0] : '';
      }
      try { await this.#send('Target.closeTarget', { targetId: tab.targetId }, undefined, 5000); } catch { /* 已关闭 */ }
      return { closed: tab.tabId, activeTabId: this.activeTabId || null };
    },

    async 'tab.activate'(args) {
      const tab = this.#getTab(args);
      this.activeTabId = tab.tabId;
      return { activeTabId: tab.tabId, tab: this.#tabView(tab) };
    },

    async 'space.list'() {
      const map = new Map();
      for (const tab of this.tabs.values()) {
        const name = tab.space || 'default';
        if (!map.has(name)) map.set(name, []);
        map.get(name).push(this.#tabView(tab));
      }
      return { spaces: [...map.entries()].map(([name, tabs]) => ({ name, tabs })) };
    },

    async 'space.close'(args) {
      const name = String(args.name || args.space || '').trim();
      if (!name) throw new ToolError('E_INTERNAL', '缺少 space 名称');
      const victims = [...this.tabs.values()].filter((tab) => (tab.space || 'default') === name);
      for (const tab of victims) {
        this.tabs.delete(tab.tabId);
        if (this.targetToTab) this.targetToTab.delete(tab.targetId);
        try { await this.#send('Target.closeTarget', { targetId: tab.targetId }, undefined, 5000); } catch { /* 已关闭 */ }
      }
      if (!this.tabs.has(this.activeTabId)) this.activeTabId = this.tabs.size ? [...this.tabs.keys()][0] : '';
      return { closed: victims.map((tab) => tab.tabId), activeTabId: this.activeTabId || null };
    },

    async 'page.navigate'(args) {
      const tab = this.#getTab(args);
      this.#markActivity(tab, { kind: 'navigate', label: args.label });
      const timeoutMs = Math.min(60000, Math.max(1000, Number(args.timeout) || 15000));
      const nav = await this.#navigate(tab, args.url, timeoutMs);
      return { url: nav.url, title: nav.title, status: nav.status, tab: this.#tabView(tab) };
    },

    async 'page.back'(args) {
      const tab = this.#getTab(args);
      this.#markActivity(tab, { kind: 'back' });
      await this.#syncHistory(tab);
      const entries = tab.history || [];
      let targetIndex = -1;
      for (let i = tab.historyIndex - 1; i >= 0; i--) {
        if (entries[i] && entries[i].url && entries[i].url !== 'about:blank') { targetIndex = i; break; }
      }
      if (targetIndex >= 0) {
        tab.loading = true;
        const waiter = this.#waitEvent(tab.sessionId, 'Page.loadEventFired', 10000);
        await this.#send('Page.navigateToHistoryEntry', { entryId: entries[targetIndex].id }, tab.sessionId, 8000);
        await waiter;
        await sleep(60);
        await this.#refreshTab(tab);
      }
      return { url: tab.url, title: tab.title, tab: this.#tabView(tab) };
    },

    async 'page.forward'(args) {
      const tab = this.#getTab(args);
      this.#markActivity(tab, { kind: 'forward' });
      await this.#syncHistory(tab);
      const entries = tab.history || [];
      let targetIndex = -1;
      for (let i = tab.historyIndex + 1; i < entries.length; i++) {
        if (entries[i] && entries[i].url && entries[i].url !== 'about:blank') { targetIndex = i; break; }
      }
      if (targetIndex >= 0) {
        tab.loading = true;
        const waiter = this.#waitEvent(tab.sessionId, 'Page.loadEventFired', 10000);
        await this.#send('Page.navigateToHistoryEntry', { entryId: entries[targetIndex].id }, tab.sessionId, 8000);
        await waiter;
        await sleep(60);
        await this.#refreshTab(tab);
      }
      return { url: tab.url, title: tab.title, tab: this.#tabView(tab) };
    },

    async 'page.reload'(args) {
      const tab = this.#getTab(args);
      this.#markActivity(tab, { kind: 'reload' });
      tab.loading = true;
      tab.error = undefined;
      const waiter = this.#waitEvent(tab.sessionId, 'Page.loadEventFired', 15000);
      await this.#send('Page.reload', { ignoreCache: false }, tab.sessionId, 8000);
      const loaded = await waiter;
      await sleep(60);
      await this.#refreshTab(tab);
      if (tab.error && tab.error.code === 'E_NAV_FAILED') throw new ToolError('E_NAV_FAILED', tab.error.message);
      return { url: tab.url, title: tab.title, status: loaded ? 'load' : 'timeout', tab: this.#tabView(tab) };
    },

    async 'page.viewport'(args) {
      const tab = this.#getTab(args);
      const viewport = await this.#setViewport(tab, args);
      return { width: viewport.width, height: viewport.height, dpr: viewport.dpr };
    },

    async 'page.state'(args) {
      const tab = this.#getTab(args);
      await this.#refreshTab(tab);
      return { tab: this.#tabView(tab) };
    },

    async 'page.snapshot'(args) {
      const tab = this.#getTab(args);
      this.#markActivity(tab, { kind: 'snapshot' });
      const scope = args.scope === 'viewport' || args.scope === 'subtree' ? args.scope : 'full_page';
      let rootUid;
      if (args.root !== undefined && args.root !== null && args.root !== '') {
        const effective = this.#effectiveTarget(tab, args.root);
        if (!effective.startsWith('@')) throw new ToolError('E_TARGET_NOT_FOUND', 'root 须为已存在的 ref');
        rootUid = Number(effective.slice(1));
      }
      if (scope === 'viewport') {
        // 触发引擎一次布局发布，保证几何不过期
        try { await this.#send('Page.captureScreenshot', { format: 'jpeg', quality: 20 }, tab.sessionId, 5000); } catch { /* ignore */ }
      }
      const raw = await this.#evalJson(tab, `floriaSnapshot(${JSON.stringify({ scope, rootUid })})`);
      const includeLoc = args.includeStableLocator !== false;
      const docId = this.#docId(tab);
      tab.refs.currentDocumentId = docId;
      tab.refs.invalidateAll();
      const refsOut = [];
      const content0 = typeof raw.content === 'string' ? raw.content : '';
      const lines = content0 ? content0.split('\n') : [];
      const uidToRef = new Map();
      for (const ref of raw.refs || []) {
        const refId = tab.refs.register({
          documentId: docId,
          uid: ref.uid,
          role: ref.role,
          name: ref.name,
          frameProvenance: ref.frameProvenance || 'page',
        });
        uidToRef.set(String(ref.uid), refId);
        const out = { refId, role: ref.role, name: ref.name || '', frameProvenance: ref.frameProvenance || 'page' };
        if (includeLoc && ref.loc) out.loc = ref.loc;
        refsOut.push(out);
      }
      const content = lines.map((line) => line.replace(/\[ref=@(\d+)(, loc=[^\]]*)?\]/g, (m, uid, locPart) => {
        const refId = uidToRef.get(uid);
        if (!refId) return '';
        return includeLoc && locPart ? `[ref=${refId}${locPart}]` : `[ref=${refId}]`;
      })).join('\n');
      return { content, refs: refsOut };
    },

    async 'page.screenshot'(args) {
      const tab = this.#getTab(args);
      this.#markActivity(tab, { kind: 'screenshot' });
      const format = args.format === 'png' ? 'png' : 'jpeg';
      const quality = Number.isFinite(Number(args.quality)) ? Math.min(100, Math.max(1, Math.round(Number(args.quality)))) : 80;
      const params = { format };
      if (format === 'jpeg') params.quality = quality;
      let width = Math.round(tab.viewport.width * tab.viewport.dpr);
      let height = Math.round(tab.viewport.height * tab.viewport.dpr);
      if (args.clip && typeof args.clip === 'object') {
        const clip = {
          x: Number(args.clip.x) || 0,
          y: Number(args.clip.y) || 0,
          width: Math.max(1, Number(args.clip.width) || 1),
          height: Math.max(1, Number(args.clip.height) || 1),
          scale: Number(args.clip.scale) || 1,
        };
        params.clip = clip;
        width = Math.round(clip.width * clip.scale);
        height = Math.round(clip.height * clip.scale);
      } else if (args.full) {
        const info = await this.#evalJson(tab, 'floriaStateInfo()');
        const clip = { x: 0, y: 0, width: Math.max(1, info.sw || tab.viewport.width), height: Math.max(1, info.sh || tab.viewport.height), scale: 1 };
        params.clip = clip;
        width = Math.round(clip.width);
        height = Math.round(clip.height);
      }
      const shot = await this.#send('Page.captureScreenshot', params, tab.sessionId, 15000);
      if (!shot || !shot.data) throw new ToolError('E_INTERNAL', '截图失败');
      return { data: shot.data, mime: format === 'png' ? 'image/png' : 'image/jpeg', width, height };
    },

    async 'page.frame'(args) {
      const tab = this.#getTab(args);
      const format = args.format === 'png' ? 'png' : 'jpeg';
      const quality = Number.isFinite(Number(args.quality)) ? Math.min(100, Math.max(1, Math.round(Number(args.quality)))) : 70;
      const params = { format };
      if (format === 'jpeg') params.quality = quality;
      const maxW = Number(args.maxWidth) || 0;
      const maxH = Number(args.maxHeight) || 0;
      let scale = 1;
      if (maxW > 0 || maxH > 0) {
        const vw = tab.viewport.width;
        const vh = tab.viewport.height;
        scale = Math.min(1, maxW > 0 ? maxW / vw : 1, maxH > 0 ? maxH / vh : 1);
        if (scale < 1) params.clip = { x: 0, y: 0, width: vw, height: vh, scale };
      }
      const shot = await this.#send('Page.captureScreenshot', params, tab.sessionId, 8000);
      if (!shot || !shot.data) throw new ToolError('E_INTERNAL', '推帧截图失败');
      const data = shot.data;
      if (data !== tab.lastFrameData) {
        tab.lastFrameData = data;
        tab.frameSeq += 1;
      }
      return {
        seq: tab.frameSeq,
        data,
        mime: format === 'png' ? 'image/png' : 'image/jpeg',
        width: Math.round(tab.viewport.width * tab.viewport.dpr * scale),
        height: Math.round(tab.viewport.height * tab.viewport.dpr * scale),
        ts: Date.now(),
      };
    },

    async 'input.mouse'(args) {
      const tab = this.#getTab(args);
      const type = String(args.type || 'click');
      const x = Number(args.x) || 0;
      const y = Number(args.y) || 0;
      const button = args.button === 'right' || args.button === 'middle' ? args.button : 'left';
      const clickCount = Number(args.clickCount) || 1;
      const modifiers = modifiersMask(args.modifiers);
      if (type === 'move') await this.#mouse(tab, 'mouseMoved', x, y, { modifiers });
      else if (type === 'down') await this.#mouse(tab, 'mousePressed', x, y, { button, clickCount, modifiers });
      else if (type === 'up') await this.#mouse(tab, 'mouseReleased', x, y, { button, clickCount, modifiers });
      else if (type === 'wheel') {
        // moli 不实现 CDP Input mouseWheel 滚动，改走页内滚动（语义同滚轮：指针下可滚动容器优先）。
        const res = await this.#evalJson(tab, `floriaWheel(${JSON.stringify(x)}, ${JSON.stringify(y)}, ${JSON.stringify(Number(args.deltaX) || 0)}, ${JSON.stringify(Number(args.deltaY) || 0)})`);
        return { ok: true, target: res.target, scrollX: res.scrollX, scrollY: res.scrollY, scrollTop: res.scrollTop };
      } else {
        await this.#mouse(tab, 'mouseMoved', x, y, { modifiers });
        await this.#mouse(tab, 'mousePressed', x, y, { button, clickCount, modifiers });
        await this.#mouse(tab, 'mouseReleased', x, y, { button, clickCount, modifiers });
      }
      return { ok: true };
    },

    async 'input.key'(args) {
      const tab = this.#getTab(args);
      const type = String(args.type || 'press');
      const modifiers = modifiersMask(args.modifiers);
      if (type === 'text') {
        await this.#send('Input.insertText', { text: String(args.text ?? args.key ?? '') }, tab.sessionId, 8000);
        return { ok: true };
      }
      const key = args.key ?? args.text ?? '';
      if (type === 'down') await this.#dispatchKey(tab, 'keyDown', key, modifiers);
      else if (type === 'up') await this.#dispatchKey(tab, 'keyUp', key, modifiers);
      else {
        await this.#dispatchKey(tab, 'keyDown', key, modifiers);
        await this.#dispatchKey(tab, 'keyUp', key, modifiers);
      }
      return { ok: true };
    },

    async 'page.click'(args) {
      const tab = this.#getTab(args);
      const effective = this.#effectiveTarget(tab, args.target);
      const before = await this.#targetIds();
      const pt = await this.#actionPoint(tab, effective);
      this.#markActivity(tab, { kind: 'click', x: pt.x, y: pt.y, label: args.label });
      const button = args.button === 'right' || args.button === 'middle' ? args.button : 'left';
      const modifiers = modifiersMask(args.modifiers);
      const clickCount = Math.max(1, Number(args.clickCount) || 1);
      const mk = (type, extra = {}) => {
        const params = { type, x: pt.x, y: pt.y, ...extra };
        if (modifiers) params.modifiers = modifiers;
        return params;
      };
      let dialogOpened = false;
      const step = async (params) => {
        const r = await this.#mouseGuarded(tab, params);
        if (r.dialogOpened) dialogOpened = true;
      };
      await step(mk('mouseMoved', { button: 'none' }));
      for (let i = 1; i <= clickCount && !dialogOpened; i++) {
        await step(mk('mousePressed', { button, clickCount: i }));
        if (dialogOpened) break;
        await step(mk('mouseReleased', { button, clickCount: i }));
      }
      if (dialogOpened) {
        await sleep(30);
        const receipt = { ok: true, url: tab.url, title: tab.title, dialog: { type: tab.dialog.type, message: tab.dialog.message } };
        if (tab.dialog.defaultPrompt) receipt.dialog.defaultPrompt = tab.dialog.defaultPrompt;
        return receipt;
      }
      await sleep(150);
      const popups = [];
      const after = await this.#targetIds();
      for (const [targetId, info] of after) {
        if (before.has(targetId) || targetId === tab.targetId) continue;
        if (info && info.type && info.type !== 'page') continue;
        try {
          const newTab = await this.#adoptTarget(targetId);
          if (newTab) popups.push({ tabId: newTab.tabId, label: newTab.label });
        } catch { /* 忽略弹窗接管失败 */ }
      }
      await this.#refreshTab(tab);
      const receipt = { ok: true, url: tab.url, title: tab.title };
      if (popups.length) receipt.popups = popups;
      if (tab.dialog) receipt.dialog = { type: tab.dialog.type, message: tab.dialog.message };
      return receipt;
    },

    async 'page.hover'(args) {
      const tab = this.#getTab(args);
      const effective = this.#effectiveTarget(tab, args.target);
      const pt = await this.#actionPoint(tab, effective);
      this.#markActivity(tab, { kind: 'hover', x: pt.x, y: pt.y, label: args.label });
      await this.#mouse(tab, 'mouseMoved', pt.x, pt.y, { modifiers: modifiersMask(args.modifiers) });
      return { ok: true, x: pt.x, y: pt.y };
    },

    async 'page.fill'(args) {
      const tab = this.#getTab(args);
      const effective = this.#effectiveTarget(tab, args.target);
      this.#markActivity(tab, { kind: 'fill', label: args.label });
      const res = await this.#evalJson(tab, `floriaFillAction(${JSON.stringify(effective)}, ${JSON.stringify(args.value ?? '')})`);
      return { ok: true, value: res.value };
    },

    async 'page.press'(args) {
      const tab = this.#getTab(args);
      this.#markActivity(tab, { kind: 'press', label: args.key });
      if (args.target !== undefined && args.target !== null && args.target !== '') {
        const effective = this.#effectiveTarget(tab, args.target);
        await this.#evalJson(tab, `floriaFocus(${JSON.stringify(effective)})`);
      }
      const modifiers = modifiersMask(args.modifiers);
      await this.#dispatchKey(tab, 'keyDown', args.key, modifiers);
      await this.#dispatchKey(tab, 'keyUp', args.key, modifiers);
      return { ok: true };
    },

    async 'page.select'(args) {
      const tab = this.#getTab(args);
      this.#markActivity(tab, { kind: 'select' });
      const effective = this.#effectiveTarget(tab, args.target);
      const spec = { value: args.value, label: args.label, index: args.index, values: args.values };
      const res = await this.#evalJson(tab, `floriaSelectAction(${JSON.stringify(effective)}, ${JSON.stringify(spec)})`);
      return { ok: true, values: res.values };
    },

    async 'page.drag'(args) {
      const tab = this.#getTab(args);
      const fromEff = this.#effectiveTarget(tab, args.from);
      const toEff = this.#effectiveTarget(tab, args.to);
      const from = await this.#actionPoint(tab, fromEff);
      const to = await this.#actionPoint(tab, toEff);
      this.#markActivity(tab, { kind: 'drag', x: to.x, y: to.y });
      const modifiers = modifiersMask(args.modifiers);
      await this.#mouse(tab, 'mouseMoved', from.x, from.y, { modifiers });
      await this.#mouse(tab, 'mousePressed', from.x, from.y, { button: 'left', clickCount: 1, modifiers });
      for (let i = 1; i <= 5; i++) {
        const x = from.x + ((to.x - from.x) * i) / 5;
        const y = from.y + ((to.y - from.y) * i) / 5;
        await this.#mouse(tab, 'mouseMoved', x, y, { modifiers });
        await sleep(20);
      }
      await this.#mouse(tab, 'mouseReleased', to.x, to.y, { button: 'left', clickCount: 1, modifiers });
      return { ok: true };
    },

    async 'page.scroll'(args) {
      const tab = this.#getTab(args);
      this.#markActivity(tab, { kind: 'scroll' });
      let effective = null;
      if (args.target !== undefined && args.target !== null && args.target !== '') {
        effective = this.#effectiveTarget(tab, args.target);
      }
      const res = await this.#evalJson(tab, `floriaScrollAction(${JSON.stringify(effective)}, ${JSON.stringify(args.deltaX ?? 0)}, ${JSON.stringify(args.deltaY ?? 0)})`);
      return { ok: true, scrollX: res.scrollX, scrollY: res.scrollY };
    },

    async 'page.wait'(args) {
      const tab = this.#getTab(args);
      const kind = String(args.for || 'load');
      if (!['selector', 'url', 'function', 'load'].includes(kind)) throw new ToolError('E_TARGET_NOT_FOUND', `未知 wait 条件：${kind}`);
      const timeoutMs = Math.min(60000, Math.max(100, Number(args.timeout) || 10000));
      const started = Date.now();
      const spec = { for: kind, selector: args.selector, url: args.url, expression: args.expression, state: args.state || 'visible' };
      for (;;) {
        let res;
        try { res = await this.#evalJson(tab, `floriaWaitCheck(${JSON.stringify(spec)})`, { timeoutMs: Math.min(5000, timeoutMs) }); }
        catch (error) {
          if (error instanceof ToolError && error.code === 'E_TARGET_NOT_FOUND') throw error;
          res = { ok: false };
        }
        if (res && res.ok) return { ok: true, elapsedMs: Date.now() - started };
        if (Date.now() - started >= timeoutMs) throw new ToolError('E_TIMEOUT', `等待超时（${kind}）`);
        await sleep(100);
      }
    },

    async 'page.evaluate'(args) {
      const tab = this.#getTab(args);
      if (args.source !== 'element-picker') this.#markActivity(tab, { kind: 'evaluate' });
      const expression = String(args.expression ?? '');
      if (!expression.trim()) throw new ToolError('E_INTERNAL', '缺少 expression');
      const timeoutMs = Math.min(60000, Math.max(500, Number(args.timeout) || 15000));
      const fnLike = /^\s*(async\s+)?function\b/.test(expression) || /^\s*(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(expression) || /^\s*async\s+(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(expression);
      const argJs = args.arg === undefined ? 'undefined' : JSON.stringify(args.arg);
      let finalExpr;
      if (fnLike) {
        finalExpr = `(async () => { const __fn = (${expression}); return await (typeof __fn === 'function' ? __fn(${argJs}) : __fn); })()`;
      } else if (args.arg !== undefined) {
        finalExpr = `(async (__arg) => { return await (${expression}); })(${argJs})`;
      } else {
        finalExpr = expression;
      }
      let res;
      try {
        res = await this.#send('Runtime.evaluate', { expression: finalExpr, returnByValue: true, awaitPromise: true, userGesture: true }, tab.sessionId, timeoutMs);
      } catch (error) {
        if (error instanceof CdpError && error.code === 'E_TIMEOUT') throw new ToolError('E_TIMEOUT', error.message);
        throw error;
      }
      if (res && res.exceptionDetails) {
        const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || '页面脚本异常';
        throw new ToolError('E_INTERNAL', String(desc).split('\n')[0]);
      }
      return { value: res && res.result ? res.result.value : undefined };
    },

    async 'page.dialog'(args) {
      const tab = this.#getTab(args);
      await this.#send('Page.handleJavaScriptDialog', { accept: args.accept !== false, promptText: args.promptText !== undefined ? String(args.promptText) : undefined }, tab.sessionId, 8000);
      tab.dialog = null;
      return { ok: true };
    },

    async 'page.cdp'(args) {
      const tab = this.#getTab(args);
      const method = String(args.method || '').trim();
      if (!method) throw new ToolError('E_INTERNAL', '缺少 method');
      const params = args.params && typeof args.params === 'object' ? args.params : {};
      const result = await this.#send(method, params, tab.sessionId, 20000);
      tab.refs.invalidateAll();
      tab.lastFrameData = '';
      return { result: result === undefined ? null : result };
    },
  };

  async #targetIds() {
    const map = new Map();
    try {
      const res = await this.#send('Target.getTargets', {}, undefined, 4000);
      for (const info of (res && res.targetInfos) || []) map.set(info.targetId, info);
    } catch { /* ignore */ }
    return map;
  }
}

export async function createEngine(options = {}) {
  const driver = new Driver(options);
  await driver.init();
  return driver;
}

export const createDriver = createEngine;
export default createEngine;
export { VERSION as ENGINE_DRIVER_VERSION };
