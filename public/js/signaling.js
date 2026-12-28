/**
 * Lightweight WebSocket signaling client.
 * Handles room join/leave, SDP offers/answers, ICE candidates,
 * and automatic reconnection with exponential backoff.
 */
export class SignalingClient {
  constructor({ onMessage, onOpen, onClose, onReplaced }) {
    this.onMessage = onMessage;
    this.onOpen = onOpen;
    this.onClose = onClose;
    this.onReplaced = onReplaced;

    this.ws = null;
    this.baseUrl = '';
    this.socketPath = '/ws';
    this.shouldReconnect = true;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.pendingQueue = [];
  }

  /**
   * Configures a remote signaling server URL (e.g. Render / Railway / Fly.io).
   */
  setBaseUrl(rawUrl) {
    this.baseUrl = typeof rawUrl === 'string' ? rawUrl.trim().replace(/\/+$/, '') : '';
  }

  /**
   * Configures the WebSocket endpoint path ('/ws' locally, '/api/ws' on Vercel Fluid Compute).
   */
  setSocketPath(path) {
    if (typeof path === 'string' && path.startsWith('/')) {
      this.socketPath = path;
    }
  }

  getSocketUrl() {
    if (this.baseUrl) {
      let wsBase = this.baseUrl;
      if (wsBase.startsWith('https://')) {
        wsBase = `wss://${wsBase.slice(8)}`;
      } else if (wsBase.startsWith('http://')) {
        wsBase = `ws://${wsBase.slice(7)}`;
      } else if (!wsBase.startsWith('wss://') && !wsBase.startsWith('ws://')) {
        wsBase = `wss://${wsBase}`;
      }
      return wsBase.endsWith('/ws') ? wsBase : `${wsBase}/ws`;
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}${this.socketPath}`;
  }

  connect() {
    this.shouldReconnect = true;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const ws = new WebSocket(this.getSocketUrl());
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.reconnectAttempts = 0;
      while (this.pendingQueue.length > 0 && ws.readyState === WebSocket.OPEN) {
        ws.send(this.pendingQueue.shift());
      }
      this.onOpen?.();
    });

    ws.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      try {
        const parsed = JSON.parse(event.data);
        this.onMessage?.(parsed);
      } catch {
        // Ignore malformed payloads
      }
    });

    ws.addEventListener('close', (event) => {
      // Code 4001: server intentionally replaced this tab with a newer tab on the same device.
      // Stop auto-reconnecting immediately so two tabs on the same phone never ping-pong!
      if (event.code === 4001) {
        this.shouldReconnect = false;
        clearTimeout(this.reconnectTimer);
        this.onReplaced?.();
        return;
      }

      this.onClose?.(event);
      if (this.shouldReconnect) {
        const delay = Math.min(1000 * Math.pow(1.6, this.reconnectAttempts), 10_000);
        this.reconnectAttempts += 1;
        this.reconnectTimer = setTimeout(() => this.connect(), delay);
      }
    });

    ws.addEventListener('error', () => {
      // 'close' event will trigger reconnect
    });
  }

  send(payload) {
    const serialized = JSON.stringify(payload);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(serialized);
    } else {
      // Keep only the latest join message if disconnected
      if (payload.type === 'join') {
        this.pendingQueue = this.pendingQueue.filter((item) => {
          try {
            return JSON.parse(item).type !== 'join';
          } catch {
            return true;
          }
        });
      }
      this.pendingQueue.push(serialized);
    }
  }

  disconnect() {
    this.shouldReconnect = false;
    clearTimeout(this.reconnectTimer);
    this.pendingQueue = [];
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
