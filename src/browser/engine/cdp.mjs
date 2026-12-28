// 最小 CDP WebSocket 客户端（无外部依赖，Node 22+ 内置 WebSocket）。
export class CdpError extends Error {
  constructor(message, code = 'E_INTERNAL') {
    super(message);
    this.name = 'CdpError';
    this.code = code;
  }
}

export class CdpClient {
  #ws = null;
  #seq = 0;
  #pending = new Map();
  #listeners = new Set();

  constructor({ wsUrl, WebSocketImpl = globalThis.WebSocket, connectTimeoutMs = 8000, defaultTimeoutMs = 30000 }) {
    this.wsUrl = wsUrl;
    this.WebSocketImpl = WebSocketImpl;
    this.connectTimeoutMs = connectTimeoutMs;
    this.defaultTimeoutMs = defaultTimeoutMs;
  }

  isOpen() {
    return !!this.#ws && this.#ws.readyState === 1;
  }

  async connect() {
    if (this.isOpen()) return;
    if (typeof this.WebSocketImpl !== 'function') throw new CdpError('当前运行时缺少 WebSocket', 'E_ENGINE_DOWN');
    const ws = new this.WebSocketImpl(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ws.close(); } catch { /* ignore */ }
        reject(new CdpError('CDP 连接超时', 'E_TIMEOUT'));
      }, this.connectTimeoutMs);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new CdpError('CDP 连接失败', 'E_ENGINE_DOWN')); }, { once: true });
    });
    this.#ws = ws;
    ws.addEventListener('message', (event) => this.#onMessage(event));
    ws.addEventListener('close', () => {
      if (this.#ws === ws) this.#ws = null;
      this.#rejectAll('CDP 连接已断开');
    });
    ws.addEventListener('error', () => { /* close 统一处理 */ });
  }

  async send(method, params = {}, sessionId, { timeoutMs } = {}) {
    if (!this.isOpen()) {
      try { await this.connect(); }
      catch (error) { throw error instanceof CdpError ? error : new CdpError(String(error?.message || error), 'E_ENGINE_DOWN'); }
    }
    const id = ++this.#seq;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return await new Promise((resolve, reject) => {
      const limit = timeoutMs || this.defaultTimeoutMs;
      const timer = setTimeout(() => {
        if (!this.#pending.has(id)) return;
        this.#pending.delete(id);
        reject(new CdpError(`CDP 命令超时：${method}`, 'E_TIMEOUT'));
      }, limit);
      this.#pending.set(id, { resolve, reject, timer, method });
      try {
        this.#ws.send(JSON.stringify(payload));
      } catch (error) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(new CdpError(`CDP 发送失败：${error?.message || error}`, 'E_ENGINE_DOWN'));
      }
    });
  }

  onEvent(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  close() {
    const ws = this.#ws;
    this.#ws = null;
    this.#rejectAll('CDP 连接已关闭');
    if (ws) { try { ws.close(); } catch { /* ignore */ } }
  }

  #onMessage(event) {
    let msg;
    try { msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.id !== undefined) {
      const pending = this.#pending.get(msg.id);
      if (!pending) return;
      this.#pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new CdpError(String(msg.error.message || msg.error.code || 'CDP 错误'), 'E_INTERNAL'));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }
    if (msg.method) {
      for (const listener of this.#listeners) {
        try { listener(msg); } catch { /* ignore */ }
      }
    }
  }

  #rejectAll(message) {
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.reject(new CdpError(`${message}：${pending.method}`, 'E_ENGINE_DOWN'));
      this.#pending.delete(id);
    }
  }
}
