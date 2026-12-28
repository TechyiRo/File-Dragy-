/**
 * Dual-mode WebRTC signaling client:
 * - 'ws' mode: native WebSocket (/ws) for local Node.js server & external WS backends
 * - 'http' mode: shared Vercel Runtime Cache signaling (/api/signal) with ordered FIFO
 *   POST delivery + ICE batching + adaptive polling so peers on different Vercel
 *   Fluid Compute instances always discover each other and never drop to Disconnected.
 */
export class SignalingClient {
  constructor({ onMessage, onOpen, onClose, onReplaced }) {
    this.onMessage = onMessage;
    this.onOpen = onOpen;
    this.onClose = onClose;
    this.onReplaced = onReplaced;

    this.mode = 'ws'; // 'ws' | 'http'
    this.ws = null;
    this.baseUrl = '';
    this.socketPath = '/ws';
    this.shouldReconnect = true;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.pendingQueue = [];

    // HTTP signaling mode state
    this.httpActive = false;
    this.httpRoom = '';
    this.httpClientId = '';
    this.httpSeq = 0;
    this.httpPollTimer = null;
    this.httpP2pConnected = false;
    this.httpSendChain = Promise.resolve();
    this.iceBatchBuffer = [];
    this.iceBatchTimer = null;
  }

  setMode(mode) {
    if (mode === 'http' || mode === 'ws') {
      this.mode = mode;
    }
  }

  setBaseUrl(rawUrl) {
    this.baseUrl = typeof rawUrl === 'string' ? rawUrl.trim().replace(/\/+$/, '') : '';
  }

  setSocketPath(path) {
    if (typeof path === 'string' && path.startsWith('/')) {
      this.socketPath = path;
    }
  }

  setP2pConnected(connected) {
    this.httpP2pConnected = Boolean(connected);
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

  getHttpEndpoint() {
    const path = this.socketPath.startsWith('/api/') ? this.socketPath : '/api/signal';
    return this.baseUrl ? `${this.baseUrl}${path}` : path;
  }

  connect() {
    this.shouldReconnect = true;

    if (this.mode === 'http') {
      if (this.httpActive) return;
      this.httpActive = true;
      this.onOpen?.();
      return;
    }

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
    if (this.mode === 'http') {
      this.sendHttp(payload);
      return;
    }

    const serialized = JSON.stringify(payload);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(serialized);
    } else {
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

  sendHttp(payload) {
    if (!payload || typeof payload.type !== 'string') return;

    if (payload.type === 'join') {
      const nextRoom = String(payload.room || '').trim().toUpperCase();
      const nextClient = String(payload.clientId || '').trim();
      if (nextRoom !== this.httpRoom) {
        this.httpSeq = 0;
      }
      this.httpRoom = nextRoom;
      if (nextClient) this.httpClientId = nextClient;
    }

    // Batch rapid trickle ICE candidates over 60ms into one ordered POST
    if (payload.type === 'ice-candidate' && payload.candidate) {
      this.iceBatchBuffer.push(payload.candidate);
      if (!this.iceBatchTimer) {
        this.iceBatchTimer = setTimeout(() => {
          this.iceBatchTimer = null;
          const batch = this.iceBatchBuffer.splice(0, this.iceBatchBuffer.length);
          if (batch.length > 0 && this.httpRoom && this.httpClientId) {
            this.enqueueHttpPost({
              type: 'ice-batch',
              room: this.httpRoom,
              clientId: this.httpClientId,
              candidates: batch,
            });
          }
        }, 60);
      }
      return;
    }

    const body = {
      ...payload,
      room: payload.room || this.httpRoom,
      clientId: payload.clientId || this.httpClientId,
    };

    this.enqueueHttpPost(body, payload.type === 'join');
  }

  enqueueHttpPost(body, startPollingAfter = false) {
    this.httpSendChain = this.httpSendChain
      .then(async () => {
        if (!this.httpActive && body.type !== 'leave') return;
        const res = await fetch(this.getHttpEndpoint(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (data && typeof data.type === 'string') {
          this.onMessage?.(data);
        }
        if (startPollingAfter && this.httpActive) {
          this.startHttpPolling();
        }
      })
      .catch(() => {
        // Retry automatically on next poll / action
      });
  }

  startHttpPolling() {
    clearTimeout(this.httpPollTimer);
    if (!this.httpActive || !this.httpRoom || !this.httpClientId) return;

    const pollOnce = async () => {
      if (!this.httpActive || !this.httpRoom || !this.httpClientId) return;
      try {
        const url = `${this.getHttpEndpoint()}?room=${encodeURIComponent(this.httpRoom)}&clientId=${encodeURIComponent(this.httpClientId)}&since=${this.httpSeq}`;
        const res = await fetch(url, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (typeof data.seq === 'number' && data.seq > this.httpSeq) {
            this.httpSeq = data.seq;
          }
          if (Array.isArray(data.messages)) {
            for (const msg of data.messages) {
              this.onMessage?.(msg);
            }
          }
        }
      } catch {
        // Keep polling gracefully across brief mobile network blips
      }

      if (this.httpActive) {
        // Fast 650ms polling during pairing; slow 8s heartbeat once P2P DataChannel is open
        const nextDelay = this.httpP2pConnected ? 8000 : 650;
        this.httpPollTimer = setTimeout(pollOnce, nextDelay);
      }
    };

    this.httpPollTimer = setTimeout(pollOnce, 450);
  }

  disconnect() {
    this.shouldReconnect = false;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.httpPollTimer);
    clearTimeout(this.iceBatchTimer);
    this.iceBatchBuffer = [];
    this.pendingQueue = [];

    if (this.mode === 'http') {
      if (this.httpActive && this.httpRoom && this.httpClientId) {
        const leaveBody = JSON.stringify({
          type: 'leave',
          room: this.httpRoom,
          clientId: this.httpClientId,
        });
        if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
          navigator.sendBeacon(this.getHttpEndpoint(), new Blob([leaveBody], { type: 'application/json' }));
        }
      }
      this.httpActive = false;
      return;
    }

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
