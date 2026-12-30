import { createTransferId } from './utils.js';

export const CHUNK_SIZE = 16 * 1024;             // Safe 16 KB baseline wire chunk
const MAX_TURBO_CHUNK_SIZE = 64 * 1024;          // 64 KB adaptive wire chunks (4x fewer SCTP calls)
const READ_BLOCK_SIZE = 4 * 1024 * 1024;         // 4 MB double-buffered disk read-ahead
const DEFAULT_HIGH_WATER_MARK = 8 * 1024 * 1024; // 8 MB hyper-speed SCTP pipeline
const DEFAULT_LOW_WATER_MARK = 2 * 1024 * 1024;  // 2 MB resume threshold
const MIN_HIGH_WATER_MARK = 256 * 1024;          // Adaptive floor for older browsers
const ANDROID_BATCH_BYTES = 1024 * 1024;         // 1 MB batched Android JNI writes (64x fewer bridge calls)
const PROGRESS_EMIT_INTERVAL_MS = 85;

function uint8ToBase64(bytes) {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function mergeArrayBuffers(buffers, totalBytes) {
  const merged = new Uint8Array(totalBytes);
  let pos = 0;
  for (let i = 0; i < buffers.length; i++) {
    const view = new Uint8Array(buffers[i]);
    merged.set(view, pos);
    pos += view.byteLength;
  }
  return merged;
}

function hasAndroidNativeSaver() {
  return Boolean(
    typeof window !== 'undefined' &&
    window.AndroidFileDragy &&
    typeof window.AndroidFileDragy.startSave === 'function'
  );
}

const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

/**
 * Peer-to-Peer WebRTC DataChannel file transfer engine.
 * - Direct DTLS-encrypted streaming with zero server storage
 * - 16 KB ArrayBuffer chunking + bufferedAmount backpressure
 * - JSON metadata header first, followed by binary chunks
 * - Automatic browser download and immediate memory buffer cleanup
 */
export class P2PFileTransfer {
  constructor({
    signaling,
    getAutoAccept,
    onStateChange,
    onPairingStage,
    onTransferUpdate,
    onIncomingOffer,
    onEdgeEvent,
    onReceivePreview,
    onError,
  }) {
    this.signaling = signaling;
    this.getAutoAccept = getAutoAccept;
    this.onStateChange = onStateChange;
    this.onPairingStage = onPairingStage;
    this.onTransferUpdate = onTransferUpdate;
    this.onIncomingOffer = onIncomingOffer;
    this.onEdgeEvent = onEdgeEvent;
    this.onReceivePreview = onReceivePreview;
    this.onError = onError;

    this.pc = null;
    this.dc = null;
    this.role = null;
    this.pendingIceCandidates = [];
    this.candidateStats = { host: 0, srflx: 0, relay: 0 };
    this.remoteCandidateCount = 0;
    this.remoteDescriptionSet = false;
    this.retryCount = 0;
    this.fatalIceFailed = false;
    this.baseIceServers = DEFAULT_ICE_SERVERS;
    this.extraTurnServers = [];
    this.iceServers = [...DEFAULT_ICE_SERVERS];
    this.iceConfigPromise = null;
    this.highWaterMark = DEFAULT_HIGH_WATER_MARK;
    this.lowWaterMark = DEFAULT_LOW_WATER_MARK;

    // Outgoing queue (sequential streaming so binary chunks never interleave)
    this.sendQueue = [];
    this.activeSend = null;
    this.pendingAckResolvers = new Map();

    // Active incoming transfer state
    this.activeReceive = null;
    this.pendingIncomingOffers = new Map();
  }

  isConnected() {
    return Boolean(this.dc && this.dc.readyState === 'open');
  }

  setIceServers(servers) {
    if (Array.isArray(servers) && servers.length > 0) {
      this.baseIceServers = servers;
      this.iceServers = [...this.baseIceServers, ...this.extraTurnServers];
      this.iceConfigPromise = Promise.resolve();
    }
  }

  addPeerIceServer(turnHint) {
    if (!turnHint || typeof turnHint !== 'object') return false;
    const rawUrls = Array.isArray(turnHint.urls)
      ? turnHint.urls
      : (typeof turnHint.urls === 'string' ? [turnHint.urls] : []);
    if (rawUrls.length === 0 || !turnHint.username || !turnHint.credential) return false;
    const key = rawUrls.join('|') + '|' + turnHint.username;
    const exists = this.extraTurnServers.some((s) => (Array.isArray(s.urls) ? s.urls.join('|') : s.urls) + '|' + s.username === key);
    if (!exists) {
      this.extraTurnServers.push({
        urls: rawUrls,
        username: turnHint.username,
        credential: turnHint.credential,
      });
      this.iceServers = [...this.baseIceServers, ...this.extraTurnServers];
      return true;
    }
    return false;
  }

  ensureIceConfig(apiBaseUrl = '') {
    if (!this.iceConfigPromise) {
      const normalizedBase = typeof apiBaseUrl === 'string' ? apiBaseUrl.trim().replace(/\/+$/, '') : '';
      const endpoint = normalizedBase ? `${normalizedBase}/api/ice-config` : '/api/ice-config';
      this.iceConfigPromise = fetch(endpoint, { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data && Array.isArray(data.iceServers) && data.iceServers.length > 0) {
            this.baseIceServers = data.iceServers;
            this.iceServers = [...this.baseIceServers, ...this.extraTurnServers];
          }
        })
        .catch(() => {
          // Keep default Google STUN servers
        });
    }
    return this.iceConfigPromise;
  }

  formatCandidateStats() {
    const s = this.candidateStats || { host: 0, srflx: 0, relay: 0 };
    const turnTag = this.extraTurnServers.length > 0 ? 'on' : 'off';
    return `local host:${s.host} srflx:${s.srflx} relay:${s.relay} · remote:${this.remoteCandidateCount || 0} · turn:${turnTag}`;
  }

  /**
   * Starts a fresh RTCPeerConnection for the current room pair.
   */
  async startConnection(role) {
    this.resetPeerConnection();
    this.signaling.resetIceState?.();
    this.fatalIceFailed = false;
    this.role = role;
    this.onStateChange?.('pairing');

    await this.ensureIceConfig();

    // Auto-include embedded Android LocalTurnRelay (127.0.0.1 loopback + LAN) when running inside APK
    if (typeof window !== 'undefined' && window.AndroidFileDragy) {
      try {
        const raw = typeof window.AndroidFileDragy.getLocalSelfTurnConfig === 'function'
          ? window.AndroidFileDragy.getLocalSelfTurnConfig()
          : (typeof window.AndroidFileDragy.getLocalTurnConfig === 'function'
            ? window.AndroidFileDragy.getLocalTurnConfig()
            : '');
        if (raw) {
          this.addPeerIceServer(JSON.parse(raw));
        }
      } catch {
        // Ignore parse error
      }
    }

    const pc = new RTCPeerConnection({
      iceCandidatePoolSize: 4,
      iceServers: this.iceServers,
    });
    this.pc = pc;

    pc.onicecandidate = (event) => {
      if (event.candidate && event.candidate.candidate) {
        const c = event.candidate;
        const typeMatch = / typ (host|srflx|relay)\b/.exec(c.candidate);
        if (typeMatch) {
          this.candidateStats[typeMatch[1]] += 1;
        }
        this.signaling.send({
          type: 'ice-candidate',
          candidate: {
            candidate: c.candidate,
            sdpMid: c.sdpMid,
            sdpMLineIndex: c.sdpMLineIndex,
          },
        });
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === 'connected') {
        if (this.dc && this.dc.readyState === 'open') {
          this.retryCount = 0;
          this.onStateChange?.('connected');
        }
      } else if (state === 'connecting') {
        if (!this.isConnected()) {
          this.onStateChange?.('pairing');
        }
      } else if (state === 'failed') {
        // Give initiator one automatic ICE retry before showing Disconnected
        if (this.role === 'initiator' && this.retryCount < 1) {
          return;
        }
        this.abortAllTransfers('Connection lost');
        if (!this.fatalIceFailed) {
          this.onStateChange?.('disconnected');
        }
      } else if (state === 'closed') {
        this.abortAllTransfers('Connection lost');
      }
    };

    pc.oniceconnectionstatechange = () => {
      const iceState = pc.iceConnectionState;
      if (iceState === 'checking') {
        this.onPairingStage?.(`Testing direct P2P path (${this.formatCandidateStats()})…`);
      } else if (iceState === 'connected' || iceState === 'completed') {
        if (this.dc && this.dc.readyState === 'open') {
          this.retryCount = 0;
          this.onStateChange?.('connected');
        }
      } else if (iceState === 'failed') {
        if (this.role === 'initiator' && this.retryCount < 1) {
          this.retryCount += 1;
          this.onStateChange?.('pairing');
          this.onPairingStage?.('Retrying P2P ICE negotiation…');
          setTimeout(() => {
            if (!this.isConnected() && this.role === 'initiator') {
              this.startConnection('initiator').catch(() => {});
            }
          }, 1200);
        } else {
          this.fatalIceFailed = true;
          const failureMsg = `Blocked by Hotspot / Firewall (${this.formatCandidateStats()}). Same Wi-Fi works directly; for Hotspot, scan your laptop local IP QR (npm start) or add Metered TURN keys in Vercel.`;
          this.onPairingStage?.(failureMsg);
          this.onStateChange?.('disconnected');
          this.onError?.(failureMsg, { fatalIce: true, title: 'Hotspot / NAT blocked direct P2P' });
        }
      }
    };

    if (role === 'initiator') {
      const dc = pc.createDataChannel('filedragy', { ordered: true });
      this.setupDataChannel(dc);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.signaling.send({
        type: 'offer',
        sdp: {
          type: pc.localDescription.type,
          sdp: pc.localDescription.sdp,
        },
      });
      this.onPairingStage?.('Offer sent · Waiting for peer answer…');
    } else {
      pc.ondatachannel = (event) => {
        this.setupDataChannel(event.channel);
      };
    }
  }

  async handleOffer(sdp) {
    if (!this.pc || this.pc.signalingState !== 'stable') {
      const queued = [...this.pendingIceCandidates];
      await this.startConnection('responder');
      if (queued.length > 0) {
        this.pendingIceCandidates.unshift(...queued);
      }
    }
    await this.pc.setRemoteDescription(new RTCSessionDescription(sdp));
    this.remoteDescriptionSet = true;
    await this.flushPendingIce();

    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    this.signaling.send({
      type: 'answer',
      sdp: {
        type: this.pc.localDescription.type,
        sdp: this.pc.localDescription.sdp,
      },
    });
    this.onPairingStage?.('Answer sent · Gathering network routes…');
  }

  async handleAnswer(sdp) {
    if (!this.pc || this.pc.signalingState !== 'have-local-offer') return;
    await this.pc.setRemoteDescription(new RTCSessionDescription(sdp));
    this.remoteDescriptionSet = true;
    await this.flushPendingIce();
    this.onPairingStage?.('Answer received · Checking network routes…');
  }

  async handleIceCandidate(candidate) {
    if (!candidate) return;
    this.remoteCandidateCount += 1;
    if (this.pc && this.pc.iceConnectionState === 'checking' && (this.remoteCandidateCount <= 6 || this.remoteCandidateCount % 4 === 0)) {
      this.onPairingStage?.(`Testing direct P2P path (${this.formatCandidateStats()})…`);
    }
    if (!this.pc || !this.remoteDescriptionSet) {
      this.pendingIceCandidates.push(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // Ignore stale ICE candidates from renegotiation
    }
  }

  async flushPendingIce() {
    while (this.pendingIceCandidates.length > 0 && this.pc) {
      const cand = this.pendingIceCandidates.shift();
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // Ignore stale candidates
      }
    }
  }

  setupDataChannel(dc) {
    this.dc = dc;
    this.highWaterMark = DEFAULT_HIGH_WATER_MARK;
    this.lowWaterMark = DEFAULT_LOW_WATER_MARK;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = this.lowWaterMark;

    dc.onopen = () => {
      this.onStateChange?.('connected');
    };

    dc.onclose = () => {
      this.abortAllTransfers('Peer disconnected');
      if (this.pc && this.pc.connectionState !== 'closed') {
        this.onStateChange?.('waiting');
      }
    };

    dc.onerror = () => {
      this.abortAllTransfers('DataChannel error');
    };

    dc.onmessage = (event) => {
      if (typeof event.data === 'string') {
        this.handleControlMessage(event.data);
      } else if (event.data instanceof ArrayBuffer) {
        this.handleBinaryChunk(event.data);
      } else if (event.data instanceof Blob) {
        // Fallback if a browser delivers Blob instead of ArrayBuffer
        event.data.arrayBuffer().then((buf) => this.handleBinaryChunk(buf));
      }
    };
  }

  /**
   * Notifies the connected peer over the DataChannel right before disconnecting
   * so the other device unlocks immediately (0ms wait) and plays disconnect animation.
   */
  notifyPeerDisconnect() {
    if (this.dc && this.dc.readyState === 'open') {
      try {
        this.dc.send(JSON.stringify({ type: 'peer-disconnect' }));
      } catch {
        // Ignore send errors on closing channel
      }
    }
  }

  /**
   * Sends a lightweight JSON UI sync event (edge-align, edge-hover, edge-release, transfer-start)
   * directly over the WebRTC DataChannel with zero server involvement.
   */
  sendEdgeEvent(payload) {
    if (!this.isConnected() || !payload || typeof payload.type !== 'string') return false;
    this.sendControl(payload);
    return true;
  }

  /**
   * Queues one or more File objects for P2P streaming.
   * Returns the list of transfer IDs created.
   */
  enqueueFiles(fileList, options = {}) {
    if (!this.isConnected()) {
      this.onError?.('Connect to a peer device before sending files.');
      return [];
    }

    const files = Array.from(fileList || []);
    const customIds = Array.isArray(options.transferIds) ? options.transferIds : [];
    const createdIds = [];

    files.forEach((file, index) => {
      const id = customIds[index] || createTransferId();
      createdIds.push(id);
      const item = {
        id,
        file,
        direction: 'send',
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type || 'application/octet-stream',
        transferred: 0,
        progress: 0,
        speed: 0,
        status: 'queued',
        cancelled: false,
      };
      this.sendQueue.push(item);
      this.emitTransfer(item);
    });

    if (!this.activeSend) {
      this.processSendQueue();
    }
    return createdIds;
  }

  getOptimalChunkSize() {
    const maxMsg = this.pc?.sctp?.maxMessageSize;
    if (Number.isFinite(maxMsg) && maxMsg >= MAX_TURBO_CHUNK_SIZE) {
      return MAX_TURBO_CHUNK_SIZE;
    }
    if (Number.isFinite(maxMsg) && maxMsg >= 32 * 1024) {
      return 32 * 1024;
    }
    return CHUNK_SIZE;
  }

  async processSendQueue() {
    if (this.activeSend || this.sendQueue.length === 0) return;

    const item = this.sendQueue.shift();
    if (item.cancelled || !this.isConnected()) {
      this.processSendQueue();
      return;
    }

    this.activeSend = item;
    item.status = 'pending';
    this.emitTransfer(item);

    try {
      const activeChunkSize = this.getOptimalChunkSize();

      // 1. Send JSON metadata header first
      this.sendControl({
        type: 'file-meta',
        id: item.id,
        fileName: item.fileName,
        fileSize: item.fileSize,
        mimeType: item.mimeType,
        chunkSize: activeChunkSize,
      });

      // 2. Wait for peer acknowledgment (instant if Auto-accept is ON, or after user taps Accept)
      const accepted = await this.waitForAck(item.id);
      if (!accepted || item.cancelled || !this.isConnected()) {
        item.status = 'cancelled';
        item.statusReason = item.cancelled ? 'Cancelled' : 'Declined by peer';
        this.emitTransfer(item);
        this.activeSend = null;
        this.processSendQueue();
        return;
      }

      // 3. Stream file in 16 KB ArrayBuffer chunks with bufferedAmount backpressure
      item.status = 'active';
      this.emitTransfer(item);
      this.sendControl({
        type: 'transfer-start',
        id: item.id,
        fileName: item.fileName,
        fileSize: item.fileSize,
        mimeType: item.mimeType,
      });

      const file = item.file;
      let offset = 0;
      let lastEmitTime = performance.now();
      let lastEmitBytes = 0;
      let smoothedSpeed = 0;

      // Double-buffered 1 MB read-ahead: start reading block 0 immediately
      let nextBlockOffset = 0;
      let nextBlockPromise = file.size > 0
        ? file.slice(0, Math.min(READ_BLOCK_SIZE, file.size)).arrayBuffer()
        : null;

      while (offset < file.size) {
        if (item.cancelled || !this.isConnected()) {
          break;
        }

        const blockBuffer = await nextBlockPromise;
        nextBlockOffset += blockBuffer.byteLength;

        // Pre-fetch next 1 MB block from disk in parallel while streaming current block!
        nextBlockPromise = nextBlockOffset < file.size
          ? file.slice(nextBlockOffset, Math.min(nextBlockOffset + READ_BLOCK_SIZE, file.size)).arrayBuffer()
          : null;

        let pos = 0;
        const blockLen = blockBuffer.byteLength;

        while (pos < blockLen) {
          if (item.cancelled || !this.isConnected()) {
            break;
          }

          if (this.dc.bufferedAmount >= this.highWaterMark) {
            await this.waitForBufferDrain(item);
            if (item.cancelled || !this.isConnected()) {
              break;
            }
          }

          const end = Math.min(pos + activeChunkSize, blockLen);
          const chunkView = new Uint8Array(blockBuffer, pos, end - pos);

          try {
            this.dc.send(chunkView);
          } catch {
            // Adaptive backpressure: if browser SCTP send queue capped lower, tighten window & retry chunk
            this.highWaterMark = Math.max(MIN_HIGH_WATER_MARK, Math.floor(this.highWaterMark / 2));
            this.lowWaterMark = Math.max(64 * 1024, Math.floor(this.highWaterMark / 4));
            if (this.dc) {
              this.dc.bufferedAmountLowThreshold = this.lowWaterMark;
            }
            await this.waitForBufferDrain(item);
            continue;
          }

          pos = end;
          offset += chunkView.byteLength;
          item.transferred = offset;
          item.progress = file.size > 0 ? Math.min(100, (offset / file.size) * 100) : 100;

          const now = performance.now();
          const elapsed = (now - lastEmitTime) / 1000;
          if (elapsed >= PROGRESS_EMIT_INTERVAL_MS / 1000 || offset >= file.size) {
            const instantSpeed = elapsed > 0 ? (offset - lastEmitBytes) / elapsed : 0;
            smoothedSpeed = smoothedSpeed === 0 ? instantSpeed : smoothedSpeed * 0.65 + instantSpeed * 0.35;
            item.speed = smoothedSpeed;
            lastEmitTime = now;
            lastEmitBytes = offset;
            this.emitTransfer(item);
          }
        }
      }

      if (item.cancelled) {
        this.sendControl({ type: 'file-cancel', id: item.id });
        item.status = 'cancelled';
        item.statusReason = 'Cancelled';
        this.emitTransfer(item);
      } else if (this.isConnected()) {
        // 4. Send explicit EOF marker so 0-byte and exact-chunk-size files finalize cleanly
        this.sendControl({ type: 'file-eof', id: item.id });
        item.progress = 100;
        item.transferred = item.fileSize;
        item.status = 'completed';
        item.statusReason = 'Sent directly';
        this.emitTransfer(item);
      }
    } catch (err) {
      if (!item.cancelled) {
        item.status = 'error';
        item.statusReason = err?.message || 'Transfer interrupted';
        this.emitTransfer(item);
      }
    } finally {
      // Release File reference promptly
      item.file = null;
      this.activeSend = null;
      this.processSendQueue();
    }
  }

  waitForAck(transferId) {
    return new Promise((resolve) => {
      this.pendingAckResolvers.set(transferId, resolve);
    });
  }

  waitForBufferDrain(item) {
    return new Promise((resolve) => {
      const dc = this.dc;
      const lowMark = this.lowWaterMark;
      if (!dc || dc.readyState !== 'open' || dc.bufferedAmount <= lowMark || item.cancelled) {
        resolve();
        return;
      }

      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        dc.removeEventListener('bufferedamountlow', onLow);
        dc.removeEventListener('close', done);
        clearInterval(guardInterval);
        resolve();
      };

      const onLow = () => {
        if (dc.bufferedAmount <= lowMark || item.cancelled) {
          done();
        }
      };

      dc.addEventListener('bufferedamountlow', onLow);
      dc.addEventListener('close', done);

      // Fast 8ms safety guard so high-speed links never idle waiting on missed events
      const guardInterval = setInterval(() => {
        if (item.cancelled || !dc || dc.readyState !== 'open' || dc.bufferedAmount <= lowMark) {
          done();
        }
      }, 8);
    });
  }

  handleControlMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'file-meta': {
        const incoming = {
          id: msg.id,
          direction: 'receive',
          fileName: msg.fileName || 'download.bin',
          fileSize: Number(msg.fileSize) || 0,
          mimeType: msg.mimeType || 'application/octet-stream',
          transferred: 0,
          progress: 0,
          speed: 0,
          status: 'pending',
          chunks: [],
          lastEmitTime: performance.now(),
          lastEmitBytes: 0,
          smoothedSpeed: 0,
        };

        this.pendingIncomingOffers.set(incoming.id, incoming);
        this.emitTransfer(incoming);

        if (this.getAutoAccept?.()) {
          this.respondToIncoming(incoming.id, true);
        } else {
          this.onIncomingOffer?.({
            id: incoming.id,
            fileName: incoming.fileName,
            fileSize: incoming.fileSize,
            mimeType: incoming.mimeType,
          });
        }
        break;
      }

      case 'file-ack': {
        const resolver = this.pendingAckResolvers.get(msg.id);
        if (resolver) {
          this.pendingAckResolvers.delete(msg.id);
          resolver(Boolean(msg.accepted));
        }
        break;
      }

      case 'file-eof': {
        if (this.activeReceive && this.activeReceive.id === msg.id) {
          this.finalizeReceive(this.activeReceive);
        }
        break;
      }

      case 'peer-disconnect': {
        this.resetPeerConnection();
        this.onStateChange?.('waiting');
        break;
      }

      case 'edge-align':
      case 'edge-hover':
      case 'edge-release':
      case 'transfer-start': {
        this.onEdgeEvent?.(msg);
        break;
      }

      case 'file-cancel': {
        // Check if peer cancelled our outgoing transfer
        if (this.activeSend && this.activeSend.id === msg.id) {
          this.activeSend.cancelled = true;
          const resolver = this.pendingAckResolvers.get(msg.id);
          if (resolver) {
            this.pendingAckResolvers.delete(msg.id);
            resolver(false);
          }
        }
        // Check if peer cancelled an incoming transfer
        if (this.activeReceive && this.activeReceive.id === msg.id) {
          this.cleanupReceiveBuffers(this.activeReceive);
          this.activeReceive.status = 'cancelled';
          this.activeReceive.statusReason = 'Cancelled by sender';
          this.emitTransfer(this.activeReceive);
          this.activeReceive = null;
        }
        const pending = this.pendingIncomingOffers.get(msg.id);
        if (pending) {
          this.pendingIncomingOffers.delete(msg.id);
          this.cleanupReceiveBuffers(pending);
          pending.status = 'cancelled';
          pending.statusReason = 'Cancelled by sender';
          this.emitTransfer(pending);
        }
        break;
      }
    }
  }

  /**
   * Accepts or declines a pending incoming file offer.
   */
  respondToIncoming(transferId, accepted) {
    const incoming = this.pendingIncomingOffers.get(transferId);
    if (!incoming) return;
    this.pendingIncomingOffers.delete(transferId);

    if (!accepted) {
      this.cleanupReceiveBuffers(incoming);
      incoming.status = 'cancelled';
      incoming.statusReason = 'Declined';
      this.emitTransfer(incoming);
      this.sendControl({ type: 'file-ack', id: transferId, accepted: false });
      return;
    }

    this.activeReceive = incoming;
    incoming.status = 'active';
    incoming.lastEmitTime = performance.now();
    incoming.lastEmitBytes = 0;
    incoming.useNativeAndroid = false;
    incoming.androidBatch = [];
    incoming.androidBatchBytes = 0;

    if (hasAndroidNativeSaver()) {
      try {
        const started = window.AndroidFileDragy.startSave(incoming.id, incoming.fileName, incoming.mimeType);
        if (started) {
          incoming.useNativeAndroid = true;
        }
      } catch {
        incoming.useNativeAndroid = false;
      }
    }

    this.emitTransfer(incoming);
    this.sendControl({ type: 'file-ack', id: transferId, accepted: true });
  }

  flushAndroidBatch(rx) {
    if (!rx || !rx.useNativeAndroid || !rx.androidBatch || rx.androidBatchBytes <= 0) return;
    const merged = mergeArrayBuffers(rx.androidBatch, rx.androidBatchBytes);
    rx.androidBatch.length = 0;
    rx.androidBatchBytes = 0;
    window.AndroidFileDragy.appendChunk(rx.id, uint8ToBase64(merged));
  }

  handleBinaryChunk(arrayBuffer) {
    const rx = this.activeReceive;
    if (!rx || rx.status !== 'active') return;

    if (rx.useNativeAndroid && hasAndroidNativeSaver()) {
      // Batch incoming 16 KB chunks into 512 KB native writes (32x fewer JNI calls!)
      rx.androidBatch.push(arrayBuffer);
      rx.androidBatchBytes += arrayBuffer.byteLength;
      if (rx.androidBatchBytes >= ANDROID_BATCH_BYTES) {
        this.flushAndroidBatch(rx);
      }
      // Keep lightweight preview chunks only for small images (<= 6 MB) for floating Edge preview reveal
      if (rx.mimeType.startsWith('image/') && rx.fileSize <= 6 * 1024 * 1024 && Array.isArray(rx.chunks)) {
        rx.chunks.push(arrayBuffer);
      }
    } else {
      rx.chunks.push(arrayBuffer);
    }
    rx.transferred += arrayBuffer.byteLength;
    rx.progress = rx.fileSize > 0 ? Math.min(100, (rx.transferred / rx.fileSize) * 100) : 100;

    const now = performance.now();
    const elapsed = (now - rx.lastEmitTime) / 1000;
    if (elapsed >= PROGRESS_EMIT_INTERVAL_MS / 1000 || rx.transferred >= rx.fileSize) {
      const instantSpeed = elapsed > 0 ? (rx.transferred - rx.lastEmitBytes) / elapsed : 0;
      rx.smoothedSpeed = rx.smoothedSpeed === 0 ? instantSpeed : rx.smoothedSpeed * 0.7 + instantSpeed * 0.3;
      rx.speed = rx.smoothedSpeed;
      rx.lastEmitTime = now;
      rx.lastEmitBytes = rx.transferred;
      this.emitTransfer(rx);
    }

    // Finalize immediately once all expected bytes have arrived (for non-zero files)
    if (rx.fileSize > 0 && rx.transferred >= rx.fileSize) {
      this.finalizeReceive(rx);
    }
  }

  /**
   * Triggers automatic download on the receiving device and
   * immediately frees all file chunk buffers from browser memory.
   */
  finalizeReceive(rx) {
    if (!rx || rx.status === 'completed') return;
    this.activeReceive = null;

    if (rx.useNativeAndroid && hasAndroidNativeSaver()) {
      try {
        this.flushAndroidBatch(rx);
        window.AndroidFileDragy.finishSave(rx.id);
      } catch {
        // Ignore native finalize errors
      }

      if (
        this.onReceivePreview &&
        typeof rx.mimeType === 'string' &&
        rx.mimeType.startsWith('image/') &&
        Array.isArray(rx.chunks) &&
        rx.chunks.length > 0
      ) {
        const previewBlob = new Blob(rx.chunks, { type: rx.mimeType });
        this.cleanupReceiveBuffers(rx);
        this.onReceivePreview({
          id: rx.id,
          fileName: rx.fileName,
          fileSize: rx.fileSize,
          mimeType: rx.mimeType,
          previewUrl: URL.createObjectURL(previewBlob),
        });
      } else {
        this.cleanupReceiveBuffers(rx);
      }

      rx.progress = 100;
      rx.transferred = rx.fileSize;
      rx.status = 'completed';
      rx.statusReason = 'Saved to Downloads · Cleared';
      this.emitTransfer(rx);
      return;
    }

    const blob = new Blob(rx.chunks, { type: rx.mimeType || 'application/octet-stream' });

    // Immediately drop all raw chunk ArrayBuffers from memory
    this.cleanupReceiveBuffers(rx);

    // Optional short-lived preview URL for floating edge-receive image reveal
    if (this.onReceivePreview && typeof rx.mimeType === 'string' && rx.mimeType.startsWith('image/')) {
      const previewUrl = URL.createObjectURL(blob);
      this.onReceivePreview({
        id: rx.id,
        fileName: rx.fileName,
        fileSize: rx.fileSize,
        mimeType: rx.mimeType,
        previewUrl,
      });
    }

    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = rx.fileName;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    // Revoke ObjectURL promptly once the browser initiates disk save
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 1500);

    rx.progress = 100;
    rx.transferred = rx.fileSize;
    rx.status = 'completed';
    rx.statusReason = 'Downloaded · Memory cleared';
    this.emitTransfer(rx);
  }

  cleanupReceiveBuffers(rx) {
    if (!rx) return;
    if (Array.isArray(rx.androidBatch)) {
      rx.androidBatch.length = 0;
    }
    rx.androidBatch = null;
    rx.androidBatchBytes = 0;
    if (rx.useNativeAndroid && rx.status !== 'completed' && hasAndroidNativeSaver()) {
      try {
        window.AndroidFileDragy.abortSave(rx.id);
      } catch {
        // Ignore
      }
    }
    if (Array.isArray(rx.chunks)) {
      rx.chunks.length = 0;
    }
    rx.chunks = null;
  }

  cancelTransfer(transferId) {
    // Queued outgoing
    const qIdx = this.sendQueue.findIndex((t) => t.id === transferId);
    if (qIdx !== -1) {
      const [removed] = this.sendQueue.splice(qIdx, 1);
      removed.cancelled = true;
      removed.file = null;
      removed.status = 'cancelled';
      removed.statusReason = 'Cancelled';
      this.emitTransfer(removed);
      return;
    }

    // Active outgoing
    if (this.activeSend && this.activeSend.id === transferId) {
      this.activeSend.cancelled = true;
      const resolver = this.pendingAckResolvers.get(transferId);
      if (resolver) {
        this.pendingAckResolvers.delete(transferId);
        resolver(false);
      }
      this.sendControl({ type: 'file-cancel', id: transferId });
      return;
    }

    // Pending incoming offer
    if (this.pendingIncomingOffers.has(transferId)) {
      this.respondToIncoming(transferId, false);
      return;
    }

    // Active incoming
    if (this.activeReceive && this.activeReceive.id === transferId) {
      this.sendControl({ type: 'file-cancel', id: transferId });
      this.cleanupReceiveBuffers(this.activeReceive);
      this.activeReceive.status = 'cancelled';
      this.activeReceive.statusReason = 'Cancelled';
      this.emitTransfer(this.activeReceive);
      this.activeReceive = null;
    }
  }

  abortAllTransfers(reason = 'Disconnected') {
    for (const [, resolve] of this.pendingAckResolvers) {
      resolve(false);
    }
    this.pendingAckResolvers.clear();

    if (this.activeSend) {
      this.activeSend.cancelled = true;
      this.activeSend.file = null;
      this.activeSend.status = 'cancelled';
      this.activeSend.statusReason = reason;
      this.emitTransfer(this.activeSend);
      this.activeSend = null;
    }

    while (this.sendQueue.length > 0) {
      const item = this.sendQueue.shift();
      item.cancelled = true;
      item.file = null;
      item.status = 'cancelled';
      item.statusReason = reason;
      this.emitTransfer(item);
    }

    if (this.activeReceive) {
      this.cleanupReceiveBuffers(this.activeReceive);
      this.activeReceive.status = 'cancelled';
      this.activeReceive.statusReason = reason;
      this.emitTransfer(this.activeReceive);
      this.activeReceive = null;
    }

    for (const [, pending] of this.pendingIncomingOffers) {
      this.cleanupReceiveBuffers(pending);
      pending.status = 'cancelled';
      pending.statusReason = reason;
      this.emitTransfer(pending);
    }
    this.pendingIncomingOffers.clear();
  }

  sendControl(payload) {
    if (this.dc && this.dc.readyState === 'open') {
      this.dc.send(JSON.stringify(payload));
    }
  }

  emitTransfer(item) {
    this.onTransferUpdate?.({
      id: item.id,
      direction: item.direction,
      fileName: item.fileName,
      fileSize: item.fileSize,
      mimeType: item.mimeType,
      transferred: item.transferred,
      progress: item.progress,
      speed: item.speed,
      status: item.status,
      statusReason: item.statusReason || '',
    });
  }

  resetPeerConnection() {
    this.abortAllTransfers('Session reset');
    this.pendingIceCandidates = [];
    this.candidateStats = { host: 0, srflx: 0, relay: 0 };
    this.remoteCandidateCount = 0;
    this.remoteDescriptionSet = false;

    if (this.dc) {
      this.dc.onopen = null;
      this.dc.onclose = null;
      this.dc.onerror = null;
      this.dc.onmessage = null;
      try {
        this.dc.close();
      } catch {
        // Ignore close errors
      }
      this.dc = null;
    }

    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.oniceconnectionstatechange = null;
      this.pc.ondatachannel = null;
      try {
        this.pc.close();
      } catch {
        // Ignore close errors
      }
      this.pc = null;
    }
  }
}
