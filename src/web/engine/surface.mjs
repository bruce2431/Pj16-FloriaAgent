// 共享引擎画面绑定器：把 DOM 容器变成引擎页面视口（page.frame 轮询帧 + 人工输入转发 + 视口同步 + 状态轮询）。
// 多渲染消费契约见 engine/CONTRACT.md；零依赖，可在任意渲染进程（Web 侧栏、Electron 桌面端）使用。
//
// const view = createEngineSurface({ container, engineCall, onState, onError })
// await view.navigate('https://example.com'); view.setVisible(true); ... view.dispose()
//
// engineCall(cmd, args) -> Promise<{ok:true,result}|{ok:false,error:{code,message}}>（宿主注入，经网关 card-call 或进程内直连）。
export const ENGINE_FRAME_POLL_MS = 125;
export const ENGINE_STATE_POLL_MS = 250;

export function createEngineSurface(options = {}) {
  const container = options.container;
  if (!container) throw new Error('createEngineSurface 需要 container');
  const doc = container.ownerDocument || globalThis.document;
  const win = (doc && doc.defaultView) || globalThis.window;
  const engineCall = typeof options.engineCall === 'function' ? options.engineCall : null;
  const framePollMs = Number(options.framePollMs) > 0 ? Number(options.framePollMs) : ENGINE_FRAME_POLL_MS;
  const statePollMs = Number(options.statePollMs) > 0 ? Number(options.statePollMs) : ENGINE_STATE_POLL_MS;
  const quality = Number.isFinite(Number(options.quality)) ? Math.min(100, Math.max(1, Math.round(Number(options.quality)))) : 70;
  const onState = typeof options.onState === 'function' ? options.onState : null;
  const onFrame = typeof options.onFrame === 'function' ? options.onFrame : null;
  const onError = typeof options.onError === 'function' ? options.onError : null;
  const onActivity = typeof options.onActivity === 'function' ? options.onActivity : null;

  const surface = doc.createElement('div');
  surface.className = options.surfaceClass || 'floria-engine-surface';
  surface.tabIndex = 0;
  const img = doc.createElement('img');
  img.className = options.frameClass || 'floria-engine-frame';
  img.alt = '';
  // 画面帧不可拖动也不抢指针：避免按住拖动触发原生图片拖拽，导致 pointermove 中断。
  img.draggable = false;
  img.style.pointerEvents = 'none';
  img.addEventListener('dragstart', (event) => event.preventDefault());
  surface.appendChild(img);
  // Agent 光标与动作气泡（AI 操控指示；坐标/标签来自 page.state 的 tab.activity）。
  const cursor = doc.createElement('div');
  cursor.className = `floria-engine-cursor${options.cursorClass ? ' ' + options.cursorClass : ''}`;
  cursor.setAttribute('aria-hidden', 'true');
  cursor.style.cssText = 'position:absolute;left:0;top:0;z-index:5;pointer-events:none;opacity:0;transition:transform .22s cubic-bezier(.22,.61,.36,1),opacity .18s ease;will-change:transform;';
  try {
    const ns = 'http://www.w3.org/2000/svg';
    const arrow = doc.createElementNS(ns, 'svg');
    arrow.setAttribute('width', '18');
    arrow.setAttribute('height', '18');
    arrow.setAttribute('viewBox', '0 0 24 24');
    arrow.style.cssText = 'display:block;filter:drop-shadow(0 2px 4px rgba(0,0,0,.3));';
    const path = doc.createElementNS(ns, 'path');
    path.setAttribute('d', 'M4 2l16 8-7 2-3 7z');
    path.setAttribute('fill', '#7c5cff');
    path.setAttribute('stroke', '#fff');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('stroke-linejoin', 'round');
    arrow.appendChild(path);
    cursor.appendChild(arrow);
  } catch { /* 忽略 SVG 构造失败 */ }
  const cursorLabel = doc.createElement('span');
  cursorLabel.className = `floria-engine-cursor-label${options.labelClass ? ' ' + options.labelClass : ''}`;
  cursorLabel.style.cssText = 'position:absolute;left:16px;top:15px;white-space:nowrap;font:600 11px/16px system-ui,sans-serif;color:#fff;background:#7c5cff;padding:2px 7px;border-radius:8px 8px 8px 2px;box-shadow:0 2px 8px rgba(0,0,0,.25);transform:translateY(-50%);';
  cursor.appendChild(cursorLabel);
  surface.appendChild(cursor);
  container.appendChild(surface);

  const api = {
    tabId: '',
    engineUrl: '',
    disposed: false,
    visible: options.visible !== false,
    lastState: null,
  };
  let frameSeq = -1;
  let frameBusy = false;
  let stateBusy = false;
  let frameTimer = 0;
  let stateTimer = 0;
  let observer = null;
  let viewportW = 0;
  let viewportH = 0;
  let creating = null;
  let hideTimer = 0;
  let lastActivitySeq = 0;
  let cursorX = 0;
  let cursorY = 0;

  // 依据 tab.activity 更新光标位置/气泡/接管态：新序号才响应；2.4s 无新动作后淡出并通知接管结束。
  // 淡出后再次出现时先就位再淡入（避免"移动途中几乎透明"）；可见状态下平滑移动到新坐标。
  function setActivity(activity) {
    if (!activity || typeof activity !== 'object' || api.disposed) return;
    const seq = Number(activity.seq) || 0;
    if (seq && seq === lastActivitySeq) return;
    if (seq) lastActivitySeq = seq;
    if (Number.isFinite(activity.x) && Number.isFinite(activity.y)) {
      cursorX = activity.x;
      cursorY = activity.y;
    } else if (!cursorX && !cursorY) {
      const rect = surface.getBoundingClientRect();
      cursorX = Math.round((rect.width || 320) / 2);
      cursorY = Math.round((rect.height || 240) / 3);
    }
    const wasHidden = cursor.style.opacity !== '1';
    cursorLabel.textContent = activity.label ? String(activity.label) : String(activity.kind || 'ai');
    if (wasHidden) {
      cursor.style.transition = 'opacity .14s ease';
      cursor.style.transform = `translate(${cursorX}px, ${cursorY}px)`;
      cursor.style.opacity = '1';
      const restore = () => { cursor.style.transition = 'transform .22s cubic-bezier(.22,.61,.36,1),opacity .18s ease'; };
      if (win && typeof win.requestAnimationFrame === 'function') win.requestAnimationFrame(restore); else restore();
    } else {
      cursor.style.transform = `translate(${cursorX}px, ${cursorY}px)`;
      cursor.style.opacity = '1';
    }
    api.activity = activity;
    if (onActivity) { try { onActivity({ active: true, activity }); } catch { /* 忽略 */ } }
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      hideTimer = 0;
      cursor.style.opacity = '0';
      if (onActivity) { try { onActivity({ active: false, activity }); } catch { /* 忽略 */ } }
    }, 2400);
  }

  function invoke(cmd, args) {
    if (!engineCall) return Promise.resolve({ ok: false, error: { code: 'E_ENGINE_DOWN', message: '引擎未接入' } });
    let run;
    try { run = engineCall(cmd, args || {}); } catch (error) { run = Promise.reject(error); }
    return Promise.resolve(run).then(
      (res) => {
        if (res && res.ok === true) return { ok: true, result: res.result };
        if (res && res.ok === false) return { ok: false, error: res.error || { code: 'E_INTERNAL', message: '引擎错误' } };
        return { ok: true, result: res };
      },
      (error) => ({ ok: false, error: { code: 'E_ENGINE_DOWN', message: String((error && error.message) || error) } }),
    );
  }

  function emitError(error) {
    const e = error && typeof error === 'object' ? error : { code: 'E_INTERNAL', message: String(error || '引擎错误') };
    if (onError) { try { onError(e); } catch { /* 宿主回调异常不影响绑定器 */ } }
  }

  function emitState(tab) {
    if (!tab) return;
    api.lastState = tab;
    if (tab.url) api.engineUrl = String(tab.url);
    if (tab.activity) setActivity(tab.activity);
    if (onState) { try { onState(tab); } catch { /* 忽略 */ } }
  }

  function isVisible() {
    return api.visible && !api.disposed && !!surface.isConnected;
  }

  function applyViewport() {
    if (api.disposed || !api.tabId) return;
    const rect = surface.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (width < 2 || height < 2) return;
    if (width === viewportW && height === viewportH) return;
    viewportW = width;
    viewportH = height;
    invoke('page.viewport', { tabId: api.tabId, width, height, dpr: 1 }).then((res) => {
      if (res && res.ok) frameSeq = -1;
    });
  }

  function pollFrame() {
    if (api.disposed || !api.tabId || frameBusy || !isVisible()) return;
    frameBusy = true;
    invoke('page.frame', { tabId: api.tabId, format: 'jpeg', quality }).then((res) => {
      frameBusy = false;
      if (api.disposed || !res || !res.ok) return;
      const f = res.result || {};
      if (typeof f.seq === 'number' && f.seq === frameSeq) return;
      if (typeof f.seq === 'number') frameSeq = f.seq;
      const mime = typeof f.mime === 'string' && f.mime ? f.mime : 'image/jpeg';
      img.src = `data:${mime};base64,${f.data}`;
      if (onFrame) { try { onFrame(f); } catch { /* 忽略 */ } }
    });
  }

  function pollState() {
    if (api.disposed || !api.tabId || stateBusy) return;
    if (isVisible()) applyViewport();
    stateBusy = true;
    invoke('page.state', { tabId: api.tabId }).then((res) => {
      stateBusy = false;
      if (api.disposed || !res) return;
      if (!res.ok) {
        const code = res.error && res.error.code;
        // 引擎重启或标签被外部关闭后 tabId 失效：按当前地址重建标签页自愈。
        if (code === 'E_NO_TAB' || code === 'E_ENGINE_DOWN') void recoverTab();
        return;
      }
      const tab = res.result && res.result.tab;
      if (tab) emitState(tab);
    });
  }

  let recovering = false;
  let lastRecoverAt = 0;
  async function recoverTab() {
    if (api.disposed || recovering) return;
    if (Date.now() - lastRecoverAt < 3000) return;
    const url = api.engineUrl;
    if (!url || !/^https?:/i.test(url)) return;
    recovering = true;
    lastRecoverAt = Date.now();
    if (frameTimer) { clearInterval(frameTimer); frameTimer = 0; }
    if (stateTimer) { clearInterval(stateTimer); stateTimer = 0; }
    api.tabId = '';
    frameSeq = -1;
    viewportW = 0;
    viewportH = 0;
    try {
      await navigate(url);
    } finally {
      recovering = false;
    }
  }

  function startLoops() {
    if (!api.tabId || api.disposed) return;
    if (!frameTimer) frameTimer = setInterval(pollFrame, framePollMs);
    if (!stateTimer) stateTimer = setInterval(pollState, statePollMs);
    if (!observer && win && typeof win.ResizeObserver === 'function') {
      try {
        observer = new win.ResizeObserver(() => applyViewport());
        observer.observe(surface);
      } catch { observer = null; }
    }
    applyViewport();
  }

  async function createTab() {
    if (api.tabId) return { ok: true, result: { tab: { tabId: api.tabId } } };
    if (creating) return creating;
    creating = (async () => {
      const res = await invoke('tab.create', { url: 'about:blank' });
      creating = null;
      if (api.disposed) {
        const orphan = res && res.ok && res.result && res.result.tab;
        if (orphan && orphan.tabId) invoke('tab.close', { tabId: orphan.tabId });
        return { ok: false, error: { code: 'E_ENGINE_DOWN', message: '画面已销毁' } };
      }
      if (!res.ok) { emitError(res.error); return res; }
      const tab = res.result && res.result.tab;
      if (!tab || !tab.tabId) {
        const err = { code: 'E_INTERNAL', message: '引擎未返回标签页' };
        emitError(err);
        return { ok: false, error: err };
      }
      api.tabId = tab.tabId;
      emitState(tab);
      startLoops();
      return res;
    })();
    return creating;
  }

  async function navigate(url) {
    if (api.disposed) return { ok: false, error: { code: 'E_ENGINE_DOWN', message: '画面已销毁' } };
    const target = String(url || '').trim();
    if (!target) return { ok: false, error: { code: 'E_NOT_ALLOWED', message: '缺少导航地址' } };
    const ready = await createTab();
    if (!ready.ok) return ready;
    frameSeq = -1;
    let nav = await invoke('page.navigate', { tabId: api.tabId, url: target });
    const navCode = !nav.ok && nav.error && nav.error.code;
    if (navCode === 'E_NO_TAB' || navCode === 'E_ENGINE_DOWN') {
      // 旧 tabId 已失效：重建标签页后重试一次。
      api.tabId = '';
      const retryTab = await createTab();
      if (retryTab.ok) nav = await invoke('page.navigate', { tabId: api.tabId, url: target });
    }
    if (!nav.ok) { emitError(nav.error); return nav; }
    const r = nav.result || {};
    if (r.tab) emitState(r.tab);
    else if (r.url || r.title) {
      api.engineUrl = String(r.url || api.engineUrl || '');
      api.lastState = { ...(api.lastState || {}), url: api.engineUrl, title: String(r.title || (api.lastState && api.lastState.title) || '') };
      if (onState) { try { onState(api.lastState); } catch { /* 忽略 */ } }
    }
    applyViewport();
    return nav;
  }

  async function reload() {
    if (api.disposed || !api.tabId) return { ok: false, error: { code: 'E_NO_TAB', message: '没有打开的标签页' } };
    frameSeq = -1;
    const res = await invoke('page.reload', { tabId: api.tabId });
    if (!res.ok) emitError(res.error);
    else if (res.result && res.result.tab) emitState(res.result.tab);
    return res;
  }

  async function back() {
    if (api.disposed || !api.tabId) return { ok: false, error: { code: 'E_NO_TAB', message: '没有打开的标签页' } };
    frameSeq = -1;
    const res = await invoke('page.back', { tabId: api.tabId });
    if (!res.ok) emitError(res.error);
    else if (res.result && res.result.tab) emitState(res.result.tab);
    return res;
  }

  async function forward() {
    if (api.disposed || !api.tabId) return { ok: false, error: { code: 'E_NO_TAB', message: '没有打开的标签页' } };
    frameSeq = -1;
    const res = await invoke('page.forward', { tabId: api.tabId });
    if (!res.ok) emitError(res.error);
    else if (res.result && res.result.tab) emitState(res.result.tab);
    return res;
  }

  // ---------- 人工输入转发 ----------
  const pointOf = (event) => {
    const rect = surface.getBoundingClientRect();
    return {
      x: Math.max(0, Math.round(event.clientX - rect.left)),
      y: Math.max(0, Math.round(event.clientY - rect.top)),
    };
  };
  const buttonOf = (button) => (button === 1 ? 'middle' : button === 2 ? 'right' : 'left');
  const sendInput = (cmd, args) => {
    if (api.disposed || !api.tabId) return;
    invoke(cmd, { tabId: api.tabId, ...args });
  };

  // 指针语义：按下不立即下发；位移超过 6px 判为拖拽滚动（内容跟手：滚轮增量为 -位移），
  // 未拖拽则抬起时下发 click。既支持普通点击，也支持触屏/鼠标按住拖动"划动"页面。
  let press = null;
  const onPointerDown = (event) => {
    try { surface.focus(); } catch { /* 忽略 */ }
    try { event.preventDefault(); } catch { /* 忽略 */ }
    press = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      button: buttonOf(event.button),
      dragging: false,
    };
    try { if (typeof surface.setPointerCapture === 'function') surface.setPointerCapture(event.pointerId); } catch { /* 忽略 */ }
  };
  const onPointerMove = (event) => {
    if (press && press.pointerId === event.pointerId) {
      const dx = event.clientX - press.lastX;
      const dy = event.clientY - press.lastY;
      if (!press.dragging && Math.abs(event.clientX - press.startX) + Math.abs(event.clientY - press.startY) > 6) press.dragging = true;
      if (press.dragging) {
        press.lastX = event.clientX;
        press.lastY = event.clientY;
        if (dx || dy) {
          const p = pointOf(event);
          sendInput('input.mouse', { type: 'wheel', x: p.x, y: p.y, deltaX: -Math.round(dx), deltaY: -Math.round(dy) });
        }
        return;
      }
    }
    const p = pointOf(event);
    sendInput('input.mouse', { type: 'move', x: p.x, y: p.y });
  };
  const finishPress = (event, cancelled) => {
    if (!press || press.pointerId !== event.pointerId) return;
    const current = press;
    press = null;
    try { if (typeof surface.releasePointerCapture === 'function') surface.releasePointerCapture(event.pointerId); } catch { /* 忽略 */ }
    if (current.dragging || cancelled) return;
    const p = pointOf(event);
    sendInput('input.mouse', { type: 'click', x: p.x, y: p.y, button: current.button, clickCount: 1 });
  };
  const onPointerUp = (event) => finishPress(event, false);
  const onPointerCancel = (event) => finishPress(event, true);
  const onWheel = (event) => {
    event.preventDefault();
    const p = pointOf(event);
    sendInput('input.mouse', { type: 'wheel', x: p.x, y: p.y, deltaX: Math.round(event.deltaX), deltaY: Math.round(event.deltaY) });
  };
  const onKeyDown = (event) => {
    if (event.key === 'Tab') return;
    event.preventDefault();
    const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (printable) sendInput('input.key', { type: 'text', text: event.key, key: event.key, code: event.code });
    else sendInput('input.key', { type: 'down', key: event.key, code: event.code, modifiers: modifiersMask(event) });
  };
  const onKeyUp = (event) => {
    if (event.key === 'Tab') return;
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) return;
    sendInput('input.key', { type: 'up', key: event.key, code: event.code, modifiers: modifiersMask(event) });
  };
  function modifiersMask(event) {
    let mask = 0;
    if (event.altKey) mask |= 1;
    if (event.ctrlKey) mask |= 2;
    if (event.metaKey) mask |= 4;
    if (event.shiftKey) mask |= 8;
    return mask;
  }
  surface.addEventListener('pointerdown', onPointerDown);
  surface.addEventListener('pointerup', onPointerUp);
  surface.addEventListener('pointercancel', onPointerCancel);
  surface.addEventListener('pointermove', onPointerMove);
  surface.addEventListener('wheel', onWheel, { passive: false });
  surface.addEventListener('keydown', onKeyDown);
  surface.addEventListener('keyup', onKeyUp);

  Object.assign(api, {
    element: surface,
    image: img,
    call: invoke,
    navigate,
    reload,
    back,
    forward,
    syncViewport: applyViewport,
    refreshState: () => {
      if (api.disposed || !api.tabId) return Promise.resolve(null);
      stateBusy = false;
      return invoke('page.state', { tabId: api.tabId }).then((res) => {
        if (res && res.ok && res.result && res.result.tab) { emitState(res.result.tab); return res.result.tab; }
        return null;
      });
    },
    setVisible: (value) => {
      api.visible = !!value;
      if (api.visible) applyViewport();
    },
    setActivity,
    dispose: () => {
      if (api.disposed) return;
      api.disposed = true;
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
      if (frameTimer) { clearInterval(frameTimer); frameTimer = 0; }
      if (stateTimer) { clearInterval(stateTimer); stateTimer = 0; }
      if (observer) { try { observer.disconnect(); } catch { /* 忽略 */ } observer = null; }
      surface.removeEventListener('pointerdown', onPointerDown);
      surface.removeEventListener('pointerup', onPointerUp);
      surface.removeEventListener('pointercancel', onPointerCancel);
      surface.removeEventListener('pointermove', onPointerMove);
      surface.removeEventListener('wheel', onWheel);
      surface.removeEventListener('keydown', onKeyDown);
      surface.removeEventListener('keyup', onKeyUp);
      if (surface.parentNode) surface.parentNode.removeChild(surface);
      if (api.tabId) invoke('tab.close', { tabId: api.tabId });
    },
  });
  return api;
}
