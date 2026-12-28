import { SignalingClient } from './signaling.js';
import { P2PFileTransfer } from './webrtc.js';
import { EdgeTransferController } from './edge-transfer.js';
import { playIntroSplash } from './intro.js';
import {
  generateRoomCode,
  createTransferId,
  formatBytes,
  formatSpeed,
  formatEta,
  detectDeviceName,
  isMobileViewport,
  copyToClipboard,
  escapeHtml,
} from './utils.js';

// DOM references
const el = {
  workspace: document.querySelector('.workspace'),
  connectionBadge: document.getElementById('connectionBadge'),
  connectionStatusText: document.getElementById('connectionStatusText'),
  peerDeviceChip: document.getElementById('peerDeviceChip'),
  peerDeviceName: document.getElementById('peerDeviceName'),

  pairingPanel: document.getElementById('pairingPanel'),
  togglePairingBtn: document.getElementById('togglePairingBtn'),
  roomCodeDisplay: document.getElementById('roomCodeDisplay'),
  newRoomBtn: document.getElementById('newRoomBtn'),
  copyCodeBtn: document.getElementById('copyCodeBtn'),
  copyLinkBtn: document.getElementById('copyLinkBtn'),
  qrContainer: document.getElementById('qrContainer'),
  lanSelectorWrap: document.getElementById('lanSelectorWrap'),
  lanAddressSelect: document.getElementById('lanAddressSelect'),
  shareUrlPreview: document.getElementById('shareUrlPreview'),
  joinRoomForm: document.getElementById('joinRoomForm'),
  joinRoomInput: document.getElementById('joinRoomInput'),
  disconnectPeerBtn: document.getElementById('disconnectPeerBtn'),

  dropZone: document.getElementById('dropZone'),
  dropZoneTitle: document.getElementById('dropZoneTitle'),
  dropZoneSubtitle: document.getElementById('dropZoneSubtitle'),
  browseFilesBtn: document.getElementById('browseFilesBtn'),
  retryPairBtn: document.getElementById('retryPairBtn'),
  fileInput: document.getElementById('fileInput'),
  windowDropOverlay: document.getElementById('windowDropOverlay'),

  incomingPrompt: document.getElementById('incomingPrompt'),
  incomingPromptLabel: document.getElementById('incomingPromptLabel'),
  incomingPromptName: document.getElementById('incomingPromptName'),
  incomingPromptSub: document.getElementById('incomingPromptSub'),
  incomingDecisionActions: document.getElementById('incomingDecisionActions'),
  acceptIncomingBtn: document.getElementById('acceptIncomingBtn'),
  declineIncomingBtn: document.getElementById('declineIncomingBtn'),
  incomingLiveProgress: document.getElementById('incomingLiveProgress'),
  incomingProgressPct: document.getElementById('incomingProgressPct'),
  incomingProgressSpeed: document.getElementById('incomingProgressSpeed'),
  incomingProgressFill: document.getElementById('incomingProgressFill'),

  autoAcceptToggle: document.getElementById('autoAcceptToggle'),
  transferCountBadge: document.getElementById('transferCountBadge'),
  clearCompletedBtn: document.getElementById('clearCompletedBtn'),
  transferList: document.getElementById('transferList'),
  emptyTransfers: document.getElementById('emptyTransfers'),
  toastContainer: document.getElementById('toastContainer'),
  liveSpeedMetric: document.getElementById('liveSpeedMetric'),
  sessionBytesMetric: document.getElementById('sessionBytesMetric'),

  edgePortal: document.getElementById('edgePortal'),
  edgePortalLabel: document.getElementById('edgePortalLabel'),
  edgeIncomingLayer: document.getElementById('edgeIncomingLayer'),
  edgeSection: document.getElementById('edgeTransferCard'),
  edgeAlignLabel: document.getElementById('edgeAlignLabel'),
  edgeHintText: document.getElementById('edgeHintText'),
  edgeButtons: Array.from(document.querySelectorAll('.edge-seg-btn')),
  galleryCard: document.getElementById('edgeTransferCard'),
  galleryInput: document.getElementById('galleryInput'),
  addGalleryBtn: document.getElementById('addGalleryBtn'),
  clearGalleryBtn: document.getElementById('clearGalleryBtn'),
  galleryCountBadge: document.getElementById('galleryCountBadge'),
  galleryGrid: document.getElementById('galleryGrid'),
  galleryEmpty: document.getElementById('galleryEmpty'),
  brandLogoBtn: document.getElementById('brandLogoBtn'),
  scanQrBtn: document.getElementById('scanQrBtn'),
  qrScannerModal: document.getElementById('qrScannerModal'),
  qrScannerVideo: document.getElementById('qrScannerVideo'),
  qrScannerStatus: document.getElementById('qrScannerStatus'),
  closeQrScannerBtn: document.getElementById('closeQrScannerBtn'),
};

function getClientId() {
  try {
    let id = sessionStorage.getItem('filedragy_client_id');
    if (!id) {
      id = createTransferId();
      sessionStorage.setItem('filedragy_client_id', id);
    }
    return id;
  } catch {
    return createTransferId();
  }
}

const state = {
  clientId: getClientId(),
  roomCode: '',
  deviceName: detectDeviceName(),
  peerDeviceName: 'Peer Device',
  connectionState: 'waiting', // waiting | pairing | connected | disconnected
  lanOrigins: [],
  selectedShareOrigin: window.location.origin,
  transfers: new Map(),
  activeOfferId: null,
  activeBannerReceiveId: null,
  pairingTimeout: null,
};

// Toast notifications
function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  el.toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.2s ease';
    setTimeout(() => toast.remove(), 220);
  }, 3200);
}

// Share link & QR code rendering
function getShareUrl() {
  return `${state.selectedShareOrigin}/?room=${encodeURIComponent(state.roomCode)}`;
}

function renderQrCode() {
  if (!state.roomCode) return;
  const url = getShareUrl();
  el.shareUrlPreview.textContent = url;
  el.shareUrlPreview.title = url;

  if (typeof window.qrcode === 'function') {
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      el.qrContainer.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
    } catch {
      el.qrContainer.textContent = state.roomCode;
    }
  }
}

async function loadNetworkInfo() {
  const host = window.location.hostname;
  const isLocalhost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (!isLocalhost) {
    state.selectedShareOrigin = window.location.origin;
    renderQrCode();
    return;
  }

  try {
    const res = await fetch('/api/network-info');
    if (!res.ok) return;
    const data = await res.json();
    const addresses = Array.isArray(data.addresses) ? data.addresses : [];
    const port = data.port || window.location.port || '3000';

    if (addresses.length > 0) {
      state.lanOrigins = addresses.map((item) => ({
        label: `${item.address}:${port} (${item.name})`,
        origin: `http://${item.address}:${port}`,
      }));
      state.selectedShareOrigin = state.lanOrigins[0].origin;

      el.lanAddressSelect.innerHTML = '';
      for (const opt of state.lanOrigins) {
        const option = document.createElement('option');
        option.value = opt.origin;
        option.textContent = opt.label;
        el.lanAddressSelect.appendChild(option);
      }
      el.lanSelectorWrap.classList.remove('hidden');
      renderQrCode();
    }
  } catch {
    // Keep window.location.origin fallback
  }
}

// Connection state UI updates
function setConnectionState(nextState) {
  state.connectionState = nextState;
  const labels = {
    waiting: 'Waiting',
    pairing: 'Pairing',
    connected: 'Connected',
    disconnected: 'Disconnected',
  };

  el.connectionBadge.className = `status-pill status-${nextState}`;
  el.connectionStatusText.textContent = labels[nextState] || 'Waiting';

  const isConnected = nextState === 'connected';
  el.workspace.classList.toggle('is-connected', isConnected);
  el.peerDeviceChip.classList.toggle('hidden', !isConnected);
  el.disconnectPeerBtn.classList.toggle('hidden', !isConnected);

  // Unlock dropzone & file picker when DataChannel is open
  el.dropZone.classList.toggle('is-locked', !isConnected);
  el.browseFilesBtn.disabled = !isConnected;

  clearTimeout(state.pairingTimeout);
  el.retryPairBtn.classList.add('hidden');

  if (isConnected) {
    el.peerDeviceName.textContent = state.peerDeviceName;
    if (isMobileViewport()) {
      el.dropZoneTitle.textContent = `Send files to ${state.peerDeviceName}`;
      el.dropZoneSubtitle.textContent = `Paired in room ${state.roomCode}. Tap below to pick photos, videos, or files — transfers work both ways.`;
      el.pairingPanel.classList.add('is-collapsed');
      el.togglePairingBtn.setAttribute('aria-expanded', 'false');
    } else {
      el.dropZoneTitle.textContent = 'Drag & drop files here';
      el.dropZoneSubtitle.textContent = `Paired with ${state.peerDeviceName} in room ${state.roomCode}. Send from either device with DTLS encryption.`;
    }
  } else if (nextState === 'pairing') {
    el.dropZoneTitle.textContent = 'Establishing encrypted P2P link…';
    el.dropZoneSubtitle.textContent = 'Exchanging WebRTC ICE candidates and DTLS handshake.';
    state.pairingTimeout = setTimeout(() => {
      if (state.connectionState === 'pairing') {
        el.dropZoneTitle.textContent = 'Still pairing over Wi-Fi…';
        el.dropZoneSubtitle.textContent = 'If stuck, make sure both devices are on the same Wi-Fi without AP isolation and Windows Firewall allows browser UDP.';
        el.retryPairBtn.classList.remove('hidden');
      }
    }, 8000);
  } else if (nextState === 'disconnected') {
    el.dropZoneTitle.textContent = 'Connection lost';
    el.dropZoneSubtitle.textContent = 'Tap Retry Pairing or re-enter the room code to reconnect.';
    el.retryPairBtn.classList.remove('hidden');
    hideIncomingBanner();
  } else {
    el.dropZoneTitle.textContent = 'Waiting for peer device…';
    el.dropZoneSubtitle.textContent = 'Scan the QR code on your phone or enter the 6-character code to unlock direct transfers.';
    hideIncomingBanner();
    if (isMobileViewport()) {
      el.pairingPanel.classList.remove('is-collapsed');
      el.togglePairingBtn.setAttribute('aria-expanded', 'true');
    }
  }
}

// Incoming File Prompt Banner
function showIncomingOfferBanner(offer) {
  state.activeOfferId = offer.id;
  state.activeBannerReceiveId = offer.id;

  el.incomingPromptLabel.textContent = 'Incoming File Prompt';
  el.incomingPromptName.textContent = offer.fileName;
  el.incomingPromptSub.textContent = `${formatBytes(offer.fileSize)} · from ${state.peerDeviceName}`;
  el.incomingDecisionActions.classList.remove('hidden');
  el.incomingLiveProgress.classList.add('hidden');
  el.incomingPrompt.classList.remove('hidden');
}

function updateIncomingBannerProgress(tx) {
  if (tx.direction !== 'receive') return;

  if (tx.status === 'active') {
    state.activeBannerReceiveId = tx.id;
    state.activeOfferId = null;
    el.incomingPromptLabel.textContent = 'Receiving Directly (P2P)';
    el.incomingPromptName.textContent = tx.fileName;
    el.incomingPromptSub.textContent = `${formatBytes(tx.transferred)} / ${formatBytes(tx.fileSize)} · from ${state.peerDeviceName}`;
    el.incomingDecisionActions.classList.add('hidden');
    el.incomingLiveProgress.classList.remove('hidden');
    el.incomingProgressPct.textContent = `${tx.progress.toFixed(1)}%`;
    el.incomingProgressSpeed.textContent = formatSpeed(tx.speed);
    el.incomingProgressFill.style.width = `${tx.progress}%`;
    el.incomingPrompt.classList.remove('hidden');
  } else if (
    (tx.status === 'completed' || tx.status === 'cancelled' || tx.status === 'error') &&
    state.activeBannerReceiveId === tx.id
  ) {
    hideIncomingBanner();
  }
}

function hideIncomingBanner() {
  state.activeOfferId = null;
  state.activeBannerReceiveId = null;
  el.incomingPrompt.classList.add('hidden');
}

// Transfer list rendering
function renderTransferItem(tx) {
  state.transfers.set(tx.id, tx);
  el.emptyTransfers.classList.add('hidden');
  el.transferCountBadge.textContent = String(state.transfers.size);

  const hasFinished = [...state.transfers.values()].some(
    (item) => item.status === 'completed' || item.status === 'cancelled' || item.status === 'error'
  );
  el.clearCompletedBtn.classList.toggle('hidden', !hasFinished);

  let card = document.getElementById(`tx-${tx.id}`);
  if (!card) {
    card = document.createElement('article');
    card.id = `tx-${tx.id}`;
    el.transferList.prepend(card);
  }

  const isSend = tx.direction === 'send';
  const dirClass = isSend ? 'direction-send' : 'direction-receive';
  const dirSymbol = isSend ? '↑' : '↓';
  const stateClass = `state-${tx.status}`;

  let pillText = 'Queued';
  let pillClass = 'state-pill-queued';
  if (tx.status === 'pending') {
    pillText = isSend ? 'Waiting for peer…' : 'Awaiting accept';
    pillClass = 'state-pill-pending';
  } else if (tx.status === 'active') {
    pillText = `${tx.progress.toFixed(1)}%`;
    pillClass = 'state-pill-active';
  } else if (tx.status === 'completed') {
    pillText = isSend ? 'Sent' : 'Downloaded · Cleared';
    pillClass = 'state-pill-completed';
  } else if (tx.status === 'cancelled' || tx.status === 'error') {
    pillText = tx.statusReason || 'Cancelled';
    pillClass = 'state-pill-cancelled';
  }

  const canCancel = tx.status === 'queued' || tx.status === 'pending' || tx.status === 'active';
  const remaining = Math.max(0, tx.fileSize - tx.transferred);
  const eta = tx.status === 'active' ? formatEta(remaining, tx.speed) : '';
  const speedText = tx.status === 'active' ? formatSpeed(tx.speed) : (tx.statusReason || '');

  card.className = `transfer-item ${stateClass}`;
  card.innerHTML = `
    <div class="transfer-top">
      <div class="transfer-file-info">
        <div class="direction-badge ${dirClass}" aria-hidden="true">${dirSymbol}</div>
        <div class="transfer-names">
          <div class="transfer-filename" title="${escapeHtml(tx.fileName)}">${escapeHtml(tx.fileName)}</div>
          <div class="transfer-meta-line">
            <span>${isSend ? 'Sending' : 'Receiving'}</span>
            <span>·</span>
            <span>${formatBytes(tx.fileSize)}</span>
          </div>
        </div>
      </div>
      <div class="transfer-right">
        <span class="state-pill ${pillClass}">${escapeHtml(pillText)}</span>
        ${canCancel ? `<button type="button" class="btn btn-danger-ghost btn-sm" data-cancel-id="${escapeHtml(tx.id)}">Cancel</button>` : ''}
      </div>
    </div>
    <div class="progress-track">
      <div class="progress-fill" style="width: ${tx.progress.toFixed(1)}%"></div>
    </div>
    <div class="transfer-stats-row">
      <span>${formatBytes(tx.transferred)} / ${formatBytes(tx.fileSize)}</span>
      <span class="transfer-speed">${escapeHtml([speedText, eta].filter(Boolean).join(' · '))}</span>
    </div>
  `;

  updateIncomingBannerProgress(tx);

  if (tx.status === 'completed' && !isSend && !card.dataset.notified) {
    card.dataset.notified = '1';
    showToast(`Downloaded "${tx.fileName}" & cleared memory buffer.`, 'success');
  }

  updateTelemetryMetrics();
}

function updateTelemetryMetrics() {
  let activeSpeed = 0;
  let totalBytes = 0;
  let hasActive = false;

  for (const item of state.transfers.values()) {
    if (item.status === 'active') {
      hasActive = true;
      activeSpeed += item.speed || 0;
      totalBytes += item.transferred || 0;
    } else if (item.status === 'completed') {
      totalBytes += item.fileSize || 0;
    }
  }

  if (el.liveSpeedMetric) {
    el.liveSpeedMetric.textContent = hasActive ? formatSpeed(activeSpeed) : '0.0 MB/s';
  }
  if (el.sessionBytesMetric) {
    el.sessionBytesMetric.textContent = formatBytes(totalBytes);
  }
  el.dropZone.classList.toggle('is-streaming', hasActive);
}

function triggerDropBurst() {
  el.dropZone.classList.remove('is-dropped');
  void el.dropZone.offsetWidth; // restart CSS keyframe animation
  el.dropZone.classList.add('is-dropped');
  setTimeout(() => el.dropZone.classList.remove('is-dropped'), 760);
}

// Initialize Signaling & WebRTC Engine
const signaling = new SignalingClient({
  onOpen: () => {
    if (state.roomCode) {
      signaling.send({
        type: 'join',
        room: state.roomCode,
        clientId: state.clientId,
        deviceName: state.deviceName,
        reattach: p2p.isConnected(),
      });
    }
  },
  onReplaced: () => {
    // Another tab on this same device took over the room — stay quiet so we never ping-pong
    p2p.resetPeerConnection();
    setConnectionState('disconnected');
    el.dropZoneTitle.textContent = 'Opened in another tab';
    el.dropZoneSubtitle.textContent = 'This room is active in another tab on this device. Close this tab or tap Retry Pairing to take over.';
    showToast('Room is active in another tab on this device.', 'info');
  },
  onClose: () => {
    // Do not interrupt an already-connected WebRTC P2P transfer if signaling WS blips
    if (!p2p.isConnected()) {
      setConnectionState('disconnected');
    }
  },
  onMessage: async (msg) => {
    switch (msg.type) {
      case 'room-reattached': {
        if (msg.peerDevice) state.peerDeviceName = msg.peerDevice;
        break;
      }

      case 'room-joined': {
        state.roomCode = msg.room;
        updateRoomDisplay(msg.room);
        if (msg.peers === 2) {
          state.peerDeviceName = msg.peerDevice || 'Peer Device';
          if (!p2p.isConnected()) {
            setConnectionState('pairing');
            await p2p.startConnection('responder');
          }
        } else if (!p2p.isConnected()) {
          setConnectionState('waiting');
        }
        break;
      }

      case 'peer-joined': {
        state.peerDeviceName = msg.peerDevice || 'Peer Device';
        showToast(`${state.peerDeviceName} joined room ${msg.room}. Pairing…`, 'info');
        setConnectionState('pairing');
        await p2p.startConnection('initiator');
        break;
      }

      case 'offer': {
        if (msg.peerDevice) state.peerDeviceName = msg.peerDevice;
        setConnectionState('pairing');
        await p2p.handleOffer(msg.sdp);
        break;
      }

      case 'answer': {
        if (msg.peerDevice) state.peerDeviceName = msg.peerDevice;
        await p2p.handleAnswer(msg.sdp);
        break;
      }

      case 'ice-candidate': {
        await p2p.handleIceCandidate(msg.candidate);
        break;
      }

      case 'peer-left': {
        // Only reset if the direct P2P DataChannel isn't actively streaming;
        // if the peer truly closed their tab, dc.onclose will clean up immediately.
        if (!p2p.isConnected()) {
          p2p.resetPeerConnection();
          setConnectionState('waiting');
          showToast('Peer left the room. Ready for a new device to pair.', 'info');
        }
        break;
      }

      case 'error': {
        showToast(msg.message || 'Signaling error', 'error');
        if (msg.code === 'ROOM_FULL') {
          joinRoom(generateRoomCode(), true);
        }
        break;
      }
    }
  },
});

let edgeController = null;

const p2p = new P2PFileTransfer({
  signaling,
  getAutoAccept: () => el.autoAcceptToggle.checked,
  onStateChange: (nextState) => {
    setConnectionState(nextState);
    if (nextState === 'connected') {
      showToast(`Connected P2P to ${state.peerDeviceName}!`, 'success');
      edgeController?.onPeerConnected(state.peerDeviceName, p2p.role === 'initiator');
    } else if (nextState === 'waiting' || nextState === 'disconnected') {
      edgeController?.onPeerDisconnected();
    }
  },
  onTransferUpdate: (tx) => {
    renderTransferItem(tx);
    edgeController?.handleTransferUpdate(tx);
  },
  onIncomingOffer: (offer) => {
    showIncomingOfferBanner(offer);
    showToast(`Incoming file: ${offer.fileName} (${formatBytes(offer.fileSize)})`, 'info');
  },
  onEdgeEvent: (msg) => {
    edgeController?.handleRemoteEdgeEvent(msg);
  },
  onReceivePreview: (preview) => {
    edgeController?.handleReceivePreview(preview);
  },
  onError: (message) => {
    showToast(message, 'error');
  },
});

edgeController = new EdgeTransferController({
  p2p,
  elements: el,
  getPeerName: () => state.peerDeviceName || 'Peer Device',
  showToast,
});

function updateRoomDisplay(code) {
  el.roomCodeDisplay.textContent = code;
  const url = new URL(window.location.href);
  url.searchParams.set('room', code);
  window.history.replaceState({}, '', url.toString());
  renderQrCode();
}

function joinRoom(rawCode, notify = false) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) {
    showToast('Room code must be 6 letters/numbers.', 'error');
    return;
  }

  p2p.resetPeerConnection();
  state.roomCode = code;
  updateRoomDisplay(code);
  setConnectionState('waiting');

  signaling.send({
    type: 'join',
    room: code,
    clientId: state.clientId,
    deviceName: state.deviceName,
  });

  if (notify) {
    showToast(`Joined room ${code}`, 'info');
  }
}

// Event Listeners
el.newRoomBtn.addEventListener('click', () => {
  joinRoom(generateRoomCode(), true);
});

el.copyCodeBtn.addEventListener('click', async () => {
  const ok = await copyToClipboard(state.roomCode);
  showToast(ok ? `Copied room code ${state.roomCode}` : 'Unable to copy room code', ok ? 'success' : 'error');
});

el.copyLinkBtn.addEventListener('click', async () => {
  const url = getShareUrl();
  const ok = await copyToClipboard(url);
  showToast(ok ? 'Copied pairing link to clipboard' : 'Unable to copy pairing link', ok ? 'success' : 'error');
});

el.lanAddressSelect.addEventListener('change', (e) => {
  state.selectedShareOrigin = e.target.value;
  renderQrCode();
});

el.joinRoomForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const code = el.joinRoomInput.value.trim().toUpperCase();
  if (code.length !== 6) {
    showToast('Please enter a 6-character room code.', 'error');
    el.joinRoomInput.focus();
    return;
  }
  el.joinRoomInput.value = '';
  joinRoom(code, true);
});

el.joinRoomInput.addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6);
});

el.disconnectPeerBtn.addEventListener('click', () => {
  signaling.send({ type: 'leave' });
  joinRoom(generateRoomCode());
  showToast('Disconnected and created a fresh room.', 'info');
});

el.togglePairingBtn.addEventListener('click', () => {
  const collapsed = el.pairingPanel.classList.toggle('is-collapsed');
  el.togglePairingBtn.setAttribute('aria-expanded', String(!collapsed));
});

// Incoming Prompt Decision Buttons
el.acceptIncomingBtn.addEventListener('click', () => {
  if (!state.activeOfferId) return;
  p2p.respondToIncoming(state.activeOfferId, true);
});

el.declineIncomingBtn.addEventListener('click', () => {
  if (!state.activeOfferId) return;
  p2p.respondToIncoming(state.activeOfferId, false);
  hideIncomingBanner();
});

// Transfer list cancel delegation
el.transferList.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-cancel-id]');
  if (!btn) return;
  p2p.cancelTransfer(btn.getAttribute('data-cancel-id'));
});

el.clearCompletedBtn.addEventListener('click', () => {
  for (const [id, tx] of state.transfers.entries()) {
    if (tx.status === 'completed' || tx.status === 'cancelled' || tx.status === 'error') {
      state.transfers.delete(id);
      document.getElementById(`tx-${id}`)?.remove();
    }
  }
  el.transferCountBadge.textContent = String(state.transfers.size);
  if (state.transfers.size === 0) {
    el.emptyTransfers.classList.remove('hidden');
  }
  el.clearCompletedBtn.classList.add('hidden');
  updateTelemetryMetrics();
});

// File Selection & Drag-and-Drop
function triggerFilePicker() {
  if (!p2p.isConnected()) {
    showToast('Pair a device first using the QR code or 6-character code.', 'info');
    return;
  }
  el.fileInput.click();
}

el.browseFilesBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  triggerFilePicker();
});

el.retryPairBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (state.roomCode) {
    signaling.connect();
    signaling.send({ type: 'leave' });
    setTimeout(() => joinRoom(state.roomCode, true), 150);
  }
});

el.dropZone.addEventListener('click', () => {
  triggerFilePicker();
});

el.dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    triggerFilePicker();
  }
});

el.fileInput.addEventListener('change', (e) => {
  if (e.target.files && e.target.files.length > 0) {
    triggerDropBurst();
    p2p.enqueueFiles(e.target.files);
    e.target.value = '';
  }
});

// Dropzone drag events
el.dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (p2p.isConnected()) {
    el.dropZone.classList.add('is-dragover');
  }
});

el.dropZone.addEventListener('dragleave', () => {
  el.dropZone.classList.remove('is-dragover');
});

el.dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  e.stopPropagation();
  windowDragDepth = 0;
  el.windowDropOverlay.classList.remove('visible');
  el.dropZone.classList.remove('is-dragover');
  if (!p2p.isConnected()) {
    showToast('Pair a device first to send files.', 'info');
    return;
  }
  if (e.dataTransfer?.files?.length) {
    triggerDropBurst();
    p2p.enqueueFiles(e.dataTransfer.files);
  }
});

// Full-window drag overlay for effortless desktop dragging
let windowDragDepth = 0;

window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types?.includes('Files') || !p2p.isConnected()) return;
  windowDragDepth += 1;
  el.windowDropOverlay.classList.add('visible');
});

window.addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
});

window.addEventListener('dragleave', () => {
  if (windowDragDepth > 0) windowDragDepth -= 1;
  if (windowDragDepth === 0) {
    el.windowDropOverlay.classList.remove('visible');
  }
});

window.addEventListener('drop', (e) => {
  e.preventDefault();
  windowDragDepth = 0;
  el.windowDropOverlay.classList.remove('visible');
  if (!p2p.isConnected()) return;
  if (e.dataTransfer?.files?.length && e.target !== el.dropZone && !el.dropZone.contains(e.target)) {
    triggerDropBurst();
    p2p.enqueueFiles(e.dataTransfer.files);
  }
});

// Reconnect signaling cleanly when mobile browser resumes from camera / background
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !p2p.isConnected() && signaling.shouldReconnect) {
    signaling.connect();
  }
});

// Ensure memory buffers and Object URLs are cleared on page unload
window.addEventListener('beforeunload', () => {
  edgeController?.destroy();
  p2p.resetPeerConnection();
  signaling.disconnect();
});

el.brandLogoBtn?.addEventListener('click', () => {
  playIntroSplash();
});

// Hide Android APK download buttons when already running inside the native Android APK
if (window.AndroidFileDragy) {
  document.getElementById('downloadApkBtn')?.classList.add('hidden');
  document.getElementById('footerApkBar')?.classList.add('hidden');
}

// Animated File-Spiral Showcase when hovering/tapping the Android App button
function launchAndroidFileSpiral(triggerEl) {
  const rect = triggerEl.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;

  const burstLayer = document.createElement('div');
  burstLayer.className = 'apk-spiral-burst';
  burstLayer.style.left = `${cx}px`;
  burstLayer.style.top = `${cy}px`;

  // Expanding emerald-cyan spiral shockwave ring
  const ring = document.createElement('span');
  ring.className = 'apk-spiral-wave';
  burstLayer.appendChild(ring);

  // 8 miniature glowing file cards spiraling smoothly out from the button
  const colors = ['#22d3ee', '#34d399', '#818cf8', '#38bdf8', '#c084fc', '#22d3ee', '#34d399', '#818cf8'];
  for (let i = 0; i < 8; i++) {
    const fileCard = document.createElement('span');
    fileCard.className = 'apk-spiral-file';
    const startAngle = (i / 8) * Math.PI * 2;
    const endAngle = startAngle + Math.PI * 1.45;
    const radius = 58 + (i % 3) * 18;
    const midR = radius * 0.52;
    const midAngle = startAngle + Math.PI * 0.65;

    fileCard.style.setProperty('--mx', `${(Math.cos(midAngle) * midR).toFixed(1)}px`);
    fileCard.style.setProperty('--my', `${(Math.sin(midAngle) * midR).toFixed(1)}px`);
    fileCard.style.setProperty('--ex', `${(Math.cos(endAngle) * radius).toFixed(1)}px`);
    fileCard.style.setProperty('--ey', `${(Math.sin(endAngle) * radius).toFixed(1)}px`);
    fileCard.style.setProperty('--rot', `${Math.round((endAngle * 180) / Math.PI)}deg`);
    fileCard.style.setProperty('--delay', `${i * 28}ms`);
    fileCard.style.setProperty('--file-color', colors[i]);
    burstLayer.appendChild(fileCard);
  }

  document.body.appendChild(burstLayer);
  setTimeout(() => burstLayer.remove(), 950);
}

document.querySelectorAll('.apk-spiral-trigger').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (typeof navigator.vibrate === 'function') navigator.vibrate([15, 25, 20]);
    btn.classList.remove('is-spiraling');
    void btn.offsetWidth;
    btn.classList.add('is-spiraling');
    launchAndroidFileSpiral(btn);
    showToast('Downloading FileDragy.apk for Android…', 'success');
    setTimeout(() => btn.classList.remove('is-spiraling'), 850);
  });
});

// Register Service Worker for offline shell support
if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// In-App Camera QR Scanner (Android App & Mobile Chrome)
let qrScanStream = null;
let qrScanRaf = null;

function extractRoomCodeFromQr(rawValue) {
  const text = String(rawValue || '').trim();
  if (/^[A-Za-z0-9]{6}$/.test(text)) return text.toUpperCase();
  try {
    const parsed = new URL(text);
    const param = (parsed.searchParams.get('room') || '').trim().toUpperCase();
    if (/^[A-Z0-9]{6}$/.test(param)) return param;
  } catch {
    const match = text.match(/[?&]room=([A-Za-z0-9]{6})/i);
    if (match) return match[1].toUpperCase();
  }
  return null;
}

function stopQrScanner() {
  if (qrScanRaf) {
    cancelAnimationFrame(qrScanRaf);
    qrScanRaf = null;
  }
  if (qrScanStream) {
    qrScanStream.getTracks().forEach((t) => t.stop());
    qrScanStream = null;
  }
  if (el.qrScannerVideo) {
    el.qrScannerVideo.srcObject = null;
  }
  el.qrScannerModal?.classList.add('hidden');
}

async function startQrScanner() {
  if (!navigator.mediaDevices?.getUserMedia) {
    showToast('Camera access requires HTTPS or the installed Android app.', 'error');
    return;
  }

  el.qrScannerModal?.classList.remove('hidden');
  if (el.qrScannerStatus) el.qrScannerStatus.textContent = 'Starting camera…';

  try {
    qrScanStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
    el.qrScannerVideo.srcObject = qrScanStream;
    await el.qrScannerVideo.play();

    if (typeof window.BarcodeDetector !== 'function') {
      if (el.qrScannerStatus) {
        el.qrScannerStatus.textContent = 'Point phone camera app at QR or type the 6-char room code.';
      }
      return;
    }

    const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    if (el.qrScannerStatus) el.qrScannerStatus.textContent = 'Align laptop QR code inside the frame…';

    const scanLoop = async () => {
      if (!qrScanStream) return;
      try {
        const codes = await detector.detect(el.qrScannerVideo);
        for (const item of codes) {
          const code = extractRoomCodeFromQr(item.rawValue);
          if (code) {
            if (typeof navigator.vibrate === 'function') navigator.vibrate(30);
            stopQrScanner();
            joinRoom(code, true);
            return;
          }
        }
      } catch {
        // Ignore single-frame detection errors
      }
      qrScanRaf = requestAnimationFrame(scanLoop);
    };
    qrScanRaf = requestAnimationFrame(scanLoop);
  } catch {
    if (el.qrScannerStatus) el.qrScannerStatus.textContent = 'Camera permission denied. Enter the 6-char code manually.';
    showToast('Camera permission denied. You can still pair with the 6-char code.', 'error');
  }
}

el.scanQrBtn?.addEventListener('click', () => startQrScanner());
el.closeQrScannerBtn?.addEventListener('click', () => stopQrScanner());
el.qrScannerModal?.addEventListener('click', (e) => {
  if (e.target === el.qrScannerModal) stopQrScanner();
});

async function loadRuntimeConfig() {
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// Boot Application
async function init() {
  // Start cinematic splash intro immediately while signaling & pairing connect in background
  playIntroSplash();

  const params = new URLSearchParams(window.location.search);
  const urlRoom = (params.get('room') || '').trim().toUpperCase();
  const openedViaLink = /^[A-Z0-9]{6}$/.test(urlRoom);
  const initialRoom = openedViaLink ? urlRoom : generateRoomCode();

  state.roomCode = initialRoom;
  updateRoomDisplay(initialRoom);
  if (openedViaLink) {
    setConnectionState('pairing');
    showToast(`Joining room ${initialRoom}…`, 'info');
  }
  loadNetworkInfo();

  const runtimeConfig = await loadRuntimeConfig();
  if (runtimeConfig) {
    if (runtimeConfig.signalingPath) {
      signaling.setSocketPath(runtimeConfig.signalingPath);
    }
    if (runtimeConfig.signalingUrl) {
      signaling.setBaseUrl(runtimeConfig.signalingUrl);
    }
    if (Array.isArray(runtimeConfig.iceServers) && runtimeConfig.iceServers.length > 0) {
      p2p.setIceServers(runtimeConfig.iceServers);
    }
  }

  await p2p.ensureIceConfig(runtimeConfig?.signalingUrl || '');
  signaling.connect();
}

init();
