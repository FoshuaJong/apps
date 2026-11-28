// WebSocket connection to a room. Reconnects with backoff, keeps a server
// clock offset for timers, and hands messages to the app.

const PING_MS = 20_000;
const MAX_BACKOFF_MS = 10_000;

export class Connection {
  /**
   * @param {string} code room code
   * @param {{ onState: Function, onError: Function, onPresence: Function, onStatus: Function, onGone: Function }} handlers
   * @param {() => string} getToken
   */
  constructor(code, handlers, getToken) {
    this.code = code;
    this.handlers = handlers;
    this.getToken = getToken;
    this.ws = null;
    this.backoff = 1000;
    this.closedForGood = false;
    this.clockOffset = 0;
    this.pingTimer = null;
    this.retryTimer = null;
    this.onVisible = () => {
      if (document.visibilityState === 'visible' && !this.isOpen() && !this.closedForGood) this.reconnectNow();
    };
    document.addEventListener('visibilitychange', this.onVisible);
    window.addEventListener('online', this.onVisible);
    this.open();
  }

  url() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/thirty-six/api/room/${encodeURIComponent(this.code)}`;
  }

  isOpen() {
    return this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  open() {
    clearTimeout(this.retryTimer);
    let ws;
    try {
      ws = new WebSocket(this.url());
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    this.handlers.onStatus('connecting');

    ws.addEventListener('open', () => {
      this.backoff = 1000;
      this.handlers.onStatus('open');
      this.sendRaw({ t: 'hello', token: this.getToken() });
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (this.isOpen()) this.ws.send('ping');
      }, PING_MS);
    });

    ws.addEventListener('message', (event) => {
      if (event.data === 'pong') return;
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.t === 'state') {
        this.clockOffset = msg.serverNow - Date.now();
        this.handlers.onState(msg);
      } else if (msg.t === 'err') {
        this.handlers.onError(msg);
      } else if (msg.t === 'cur' || msg.t === 'hover' || msg.t === 'tap') {
        this.handlers.onPresence(msg);
      }
    });

    ws.addEventListener('close', (event) => {
      clearInterval(this.pingTimer);
      if (this.ws !== ws) return;
      if (event.code === 4404 || event.code === 4410) {
        this.closedForGood = true;
        this.handlers.onGone(event.code === 4410 ? 'EXPIRED' : 'NOT_FOUND');
        return;
      }
      if (!this.closedForGood) this.scheduleRetry();
    });
  }

  scheduleRetry() {
    this.handlers.onStatus('reconnecting');
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.open(), this.backoff);
    this.backoff = Math.min(MAX_BACKOFF_MS, this.backoff * 2);
  }

  reconnectNow() {
    this.backoff = 1000;
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
    }
    this.open();
  }

  /** Server time estimate, for timers. */
  now() {
    return Date.now() + this.clockOffset;
  }

  sendRaw(payload) {
    if (!this.isOpen()) return false;
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  act(action) {
    return this.sendRaw({ t: 'act', a: action });
  }

  close() {
    this.closedForGood = true;
    clearInterval(this.pingTimer);
    clearTimeout(this.retryTimer);
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('online', this.onVisible);
    if (this.ws) {
      try { this.ws.close(1000, 'bye'); } catch { /* ignore */ }
    }
  }
}

export async function createRoom(finale) {
  const res = await fetch('/thirty-six/api/new', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ finale: Boolean(finale) }),
  });
  let body = {};
  try { body = await res.json(); } catch { /* fall through */ }
  if (!res.ok || !body.code) {
    const err = new Error(body.error || `HTTP ${res.status}`);
    err.code = body.error || 'CREATE_FAILED';
    throw err;
  }
  return body.code;
}
