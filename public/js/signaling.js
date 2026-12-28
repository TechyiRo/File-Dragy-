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

    // HTTP signaling mode state (CRDT key-per-writer sync)
    this.httpActive = false;
    this.httpRoom = '';
    this.httpClientId = '';
    this.httpDeviceName = '';
    this.httpPeerId = '';
    this.httpSeenOfferNonce = '';
    this.httpSeenAnswerNonce = '';
    this.httpSeenIceCount = 0;
    this.httpOwnIceList = [];
    this.httpPollGeneration = 0;
    this.httpMissingPeerStreak = 0;
    this.httpMissingSelfStreak = 0;
    this.httpLastJoinPayload = null;
    this.httpPollTimer = null;
    this.httpP2pConnected = false;
    this.httpSendChain = Promise.resolve();
    this.iceBatchBuffer = [];
    this.iceBatchTimer = null;
  }

  resetIceState() {
    this.httpOwnIceList = [];
    this.httpSeenIceCount = 0;
    clearTimeout(this.iceBatchTimer);
    this.iceBatchTimer = null;
    this.iceBatchBuffer = [];
  }

  resetHttpRoomSync() {
    this.httpSeenOfferNonce = '';
    this.httpSeenAnswerNonce = '';
    this.httpMissingPeerStreak = 0;
    this.httpMissingSelfStreak = 0;
    this.resetIceState();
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
      clearTimeout(this.httpPollTimer);
      this.httpPollTimer = null;
      this.httpPollGeneration += 1;

      const nextRoom = String(payload.room || '').trim().toUpperCase();
      const nextClient = String(payload.clientId || '').trim();
      if (this.httpRoom && this.httpClientId && nextRoom !== this.httpRoom) {
        const oldRoom = this.httpRoom;
        const oldClient = this.httpClientId;
        fetch(this.getHttpEndpoint(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'leave', room: oldRoom, clientId: oldClient }),
          cache: 'no-store',
        }).catch(() => {});
      }
      this.httpPeerId = '';
      this.resetHttpRoomSync();
      this.httpRoom = nextRoom;
      if (nextClient) this.httpClientId = nextClient;
      if (typeof payload.deviceName === 'string' && payload.deviceName.trim()) {
        this.httpDeviceName = payload.deviceName.trim();
      }
      this.httpLastJoinPayload = {
        type: 'join',
        room: nextRoom,
        clientId: nextClient || this.httpClientId,
        deviceName: this.httpDeviceName || payload.deviceName || '',
        turnHint: payload.turnHint || null,
        reattach: true,
      };
    }

    // Cumulative ICE state: send full candidate list after 80ms debounce so no candidate is ever lost
    if (payload.type === 'ice-candidate' && payload.candidate) {
      if (this.httpOwnIceList.length < 60) {
        this.httpOwnIceList.push(payload.candidate);
      }
      if (!this.iceBatchTimer) {
        this.iceBatchTimer = setTimeout(() => {
          this.iceBatchTimer = null;
          if (this.httpOwnIceList.length > 0 && this.httpRoom && this.httpClientId) {
            this.enqueueHttpPost({
              type: 'ice-state',
              room: this.httpRoom,
              clientId: this.httpClientId,
              candidates: [...this.httpOwnIceList],
            });
          }
        }, 80);
      }
      return;
    }

    const body = {
      ...payload,
      room: payload.room || this.httpRoom,
      clientId: payload.clientId || this.httpClientId,
    };

    if ((payload.type === 'offer' || payload.type === 'answer') && !body.deviceName && this.httpDeviceName) {
      body.deviceName = this.httpDeviceName;
    }

    this.enqueueHttpPost(body, payload.type === 'join');
  }

  enqueueHttpPost(body, startPollingAfter = false) {
    const gen = this.httpPollGeneration;
    this.httpSendChain = this.httpSendChain
      .then(async () => {
        if (!this.httpActive && body.type !== 'leave') return;
        if (body.type !== 'leave' && gen !== this.httpPollGeneration) return;
        const res = await fetch(this.getHttpEndpoint(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          cache: 'no-store',
        });
        if (!res.ok) return;
        if (body.type !== 'leave' && gen !== this.httpPollGeneration) return;
        const data = await res.json().catch(() => null);
        if (body.type === 'join' && data) {
          if (data.type === 'room-joined') {
            // Set peerId BEFORE dispatching onMessage to prevent duplicate startConnection on next poll
            this.httpPeerId = data.peers === 2 ? (data.peerId || '') : '';
          } else if (data.type === 'room-reattached' && data.peerId) {
            this.httpPeerId = data.peerId;
          }
        }
        if (data && typeof data.type === 'string') {
          await this.onMessage?.(data);
        }
        if (startPollingAfter && this.httpActive && gen === this.httpPollGeneration) {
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

    const gen = this.httpPollGeneration;
    const pollOnce = async () => {
      if (!this.httpActive || !this.httpRoom || !this.httpClientId || gen !== this.httpPollGeneration) return;
      try {
        const url = `${this.getHttpEndpoint()}?room=${encodeURIComponent(this.httpRoom)}&clientId=${encodeURIComponent(this.httpClientId)}`;
        const res = await fetch(url, { cache: 'no-store' });
        if (!this.httpActive || gen !== this.httpPollGeneration) return;
        if (res.ok) {
          const data = await res.json();
          if (!this.httpActive || gen !== this.httpPollGeneration) return;
          if (data && data.ok) {
            if (data.inRoom === false) {
              // Cache miss on own slot — do NOT emit peer-left; re-register after 3 consecutive misses
              this.httpMissingSelfStreak += 1;
              if (this.httpMissingSelfStreak >= 3 && this.httpLastJoinPayload) {
                this.httpMissingSelfStreak = 0;
                this.enqueueHttpPost(this.httpLastJoinPayload, false);
              }
            } else {
              this.httpMissingSelfStreak = 0;
              const hasIncomingOffer = Boolean(data.offer && data.offer.sdp && data.offer.nonce);

              // 1. Peer joined / replaced
              if (data.peerId) {
                this.httpMissingPeerStreak = 0;
                if (data.peerId !== this.httpPeerId) {
                  this.httpPeerId = data.peerId;
                  this.resetHttpRoomSync();
                  if (data.role === 'initiator') {
                    await this.onMessage?.({
                      type: 'peer-joined',
                      room: data.room || this.httpRoom,
                      role: 'initiator',
                      peers: 2,
                      peerDevice: data.peerDevice || 'Peer Device',
                      peerTurnHint: data.peerTurnHint || null,
                    });
                  } else if (!hasIncomingOffer) {
                    await this.onMessage?.({
                      type: 'room-joined',
                      room: data.room || this.httpRoom,
                      role: 'responder',
                      peers: 2,
                      peerDevice: data.peerDevice || 'Peer Device',
                      peerTurnHint: data.peerTurnHint || null,
                    });
                  }
                }
              } else if (!data.peerId && this.httpPeerId) {
                // 2. Peer left (require 4 consecutive misses / ~2.4s to ignore transient Vercel cache lags)
                this.httpMissingPeerStreak += 1;
                if (this.httpMissingPeerStreak >= 4) {
                  this.httpPeerId = '';
                  this.resetHttpRoomSync();
                  await this.onMessage?.({
                    type: 'peer-left',
                    room: data.room || this.httpRoom,
                    role: 'initiator',
                    peers: 1,
                  });
                }
              }

              if (!this.httpActive || gen !== this.httpPollGeneration) return;

              // 3. New offer (nonce-deduped)
              if (hasIncomingOffer && data.offer.nonce !== this.httpSeenOfferNonce) {
                this.httpSeenOfferNonce = data.offer.nonce;
                await this.onMessage?.({
                  type: 'offer',
                  sdp: data.offer.sdp,
                  peerDevice: data.offer.peerDevice || data.peerDevice || '',
                  peerTurnHint: data.peerTurnHint || null,
                });
              }

              if (!this.httpActive || gen !== this.httpPollGeneration) return;

              // 4. New answer (nonce-deduped)
              if (data.answer && data.answer.sdp && data.answer.nonce && data.answer.nonce !== this.httpSeenAnswerNonce) {
                this.httpSeenAnswerNonce = data.answer.nonce;
                await this.onMessage?.({
                  type: 'answer',
                  sdp: data.answer.sdp,
                  peerDevice: data.answer.peerDevice || data.peerDevice || '',
                  peerTurnHint: data.peerTurnHint || null,
                });
              }

              if (!this.httpActive || gen !== this.httpPollGeneration) return;

              // 5. Cumulative peer ICE candidates
              if (Array.isArray(data.peerIce) && data.peerIce.length > this.httpSeenIceCount) {
                const fresh = data.peerIce.slice(this.httpSeenIceCount);
                this.httpSeenIceCount = data.peerIce.length;
                for (const candidate of fresh) {
                  await this.onMessage?.({ type: 'ice-candidate', candidate });
                }
              }
            }
          }
        }
      } catch {
        // Keep polling gracefully across brief mobile network blips
      }

      if (this.httpActive && gen === this.httpPollGeneration) {
        // Fast 600ms polling during pairing; slow 8s heartbeat once P2P DataChannel is open
        const nextDelay = this.httpP2pConnected ? 8000 : 600;
        this.httpPollTimer = setTimeout(pollOnce, nextDelay);
      }
    };

    this.httpPollTimer = setTimeout(pollOnce, 400);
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
