import { SignalingClient } from './signaling.js';
import { P2PFileTransfer } from './webrtc.js';
import { EdgeTransferController } from './edge-transfer.js';
import { NearbyDiscoveryClient } from './nearby.js';
import { playIntroSplash } from './intro.js';
import { playConnectionVibe, playDisconnectVibe, playTransferCelebration } from './celebrations.js';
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
  qrVideoFrame: document.getElementById('qrVideoFrame'),
  qrScannerVideo: document.getElementById('qrScannerVideo'),
  qrFocusRing: document.getElementById('qrFocusRing'),
  qrScannerStatus: document.getElementById('qrScannerStatus'),
  switchQrCamBtn: document.getElementById('switchQrCamBtn'),
  torchQrBtn: document.getElementById('torchQrBtn'),
  closeQrScannerBtn: document.getElementById('closeQrScannerBtn'),
  offlineToggleBtn: document.getElementById('offlineToggleBtn'),
  offlineHostForm: document.getElementById('offlineHostForm'),
  offlineHostInput: document.getElementById('offlineHostInput'),

  nearbyDevicesCard: document.getElementById('nearbyDevicesCard'),
  nearbyCountBadge: document.getElementById('nearbyCountBadge'),
  scanNearbyBtn: document.getElementById('scanNearbyBtn'),
  myDeviceNameInput: document.getElementById('myDeviceNameInput'),
  saveDeviceNameBtn: document.getElementById('saveDeviceNameBtn'),
  transportTabs: Array.from(document.querySelectorAll('.transport-tab')),
  hotspotModeHint: document.getElementById('hotspotModeHint'),
  hotspotHintText: document.getElementById('hotspotHintText'),
  hotspotOpenIpBtn: document.getElementById('hotspotOpenIpBtn'),
  nearbyDevicesList: document.getElementById('nearbyDevicesList'),
  nearbyEmptyState: document.getElementById('nearbyEmptyState'),
  bluetoothPanel: document.getElementById('bluetoothPanel'),
  bluetoothStatusText: document.getElementById('bluetoothStatusText'),
  bluetoothDeviceList: document.getElementById('bluetoothDeviceList'),
  scanBtBtn: document.getElementById('scanBtBtn'),
  openBtSettingsBtn: document.getElementById('openBtSettingsBtn'),
  shareBtFileBtn: document.getElementById('shareBtFileBtn'),

  pinSentModal: document.getElementById('pinSentModal'),
  pinSentTarget: document.getElementById('pinSentTarget'),
  pinSentDigits: document.getElementById('pinSentDigits'),
  pinSentTimer: document.getElementById('pinSentTimer'),
  cancelPinRequestBtn: document.getElementById('cancelPinRequestBtn'),

  pinIncomingModal: document.getElementById('pinIncomingModal'),
  pinIncomingFrom: document.getElementById('pinIncomingFrom'),
  pinVerifyForm: document.getElementById('pinVerifyForm'),
  pinVerifyInput: document.getElementById('pinVerifyInput'),
  pinVerifyError: document.getElementById('pinVerifyError'),
  declinePinBtn: document.getElementById('declinePinBtn'),
  confirmPinBtn: document.getElementById('confirmPinBtn'),
};

function getSavedDeviceName() {
  try {
    if (typeof window !== 'undefined' && window.AndroidFileDragy && typeof window.AndroidFileDragy.getSavedDeviceName === 'function') {
      const nativeName = window.AndroidFileDragy.getSavedDeviceName();
      if (nativeName && nativeName.trim()) return nativeName.trim().slice(0, 32);
    }
  } catch {
    // Ignore native bridge error
  }
  try {
    const saved = localStorage.getItem('filedragy_device_name');
    if (saved && saved.trim()) return saved.trim().slice(0, 32);
  } catch {
    // Ignore storage errors
  }
  return detectDeviceName();
}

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
  deviceName: getSavedDeviceName(),
  peerDeviceName: 'Peer Device',
  peerClientId: '',
  connectionState: 'waiting', // waiting | pairing | connected | disconnected
  lanOrigins: [],
  selectedShareOrigin: window.location.origin,
  transfers: new Map(),
  activeOfferId: null,
  activeBannerReceiveId: null,
  pairingTimeout: null,
  activeIncomingPinReq: null,
  pinCountdownInterval: null,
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
  if (el.shareUrlPreview) {
    el.shareUrlPreview.textContent = url;
    el.shareUrlPreview.title = url;
  }

  if (el.qrContainer && typeof window.qrcode === 'function') {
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

      if (el.lanAddressSelect) {
        el.lanAddressSelect.innerHTML = '';
        for (const opt of state.lanOrigins) {
          const option = document.createElement('option');
          option.value = opt.origin;
          option.textContent = opt.label;
          el.lanAddressSelect.appendChild(option);
        }
      }
      el.lanSelectorWrap?.classList.remove('hidden');
      renderQrCode();
    }
  } catch {
    // Keep window.location.origin fallback
  }
}

// Connection state UI updates
function setConnectionState(nextState) {
  const prevState = state.connectionState;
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

  if (nextState !== 'pairing') {
    clearTimeout(state.pairingTimeout);
    el.retryPairBtn.classList.add('hidden');
  }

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
    if (prevState !== 'pairing') {
      clearTimeout(state.pairingTimeout);
      el.retryPairBtn.classList.add('hidden');
      el.dropZoneTitle.textContent = 'Establishing encrypted P2P link…';
      el.dropZoneSubtitle.textContent = 'Exchanging WebRTC ICE candidates and DTLS handshake.';
      state.pairingTimeout = setTimeout(() => {
        if (state.connectionState === 'pairing') {
          el.dropZoneTitle.textContent = 'Still pairing over Wi-Fi…';
          el.dropZoneSubtitle.textContent = 'If stuck, make sure both devices are on the same Wi-Fi without AP isolation and Windows Firewall allows browser UDP.';
          el.retryPairBtn.classList.remove('hidden');
        }
      }, 8000);
    }
  } else if (nextState === 'disconnected') {
    el.dropZoneTitle.textContent = 'Connection lost';
    el.dropZoneSubtitle.textContent = 'Tap Retry Pairing or re-enter the room code to reconnect.';
    el.retryPairBtn.classList.remove('hidden');
    hideIncomingBanner();
  } else {
    el.dropZoneTitle.textContent = 'Waiting for peer device…';
    el.dropZoneSubtitle.textContent = 'Select an available device on the left and confirm the 4-digit PIN to unlock direct transfers.';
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

function getAndroidLocalTurnHint() {
  try {
    if (typeof window !== 'undefined' && window.AndroidFileDragy && typeof window.AndroidFileDragy.getLocalTurnConfig === 'function') {
      const raw = window.AndroidFileDragy.getLocalTurnConfig();
      if (raw) return JSON.parse(raw);
    }
  } catch {
    // Ignore parse error
  }
  return null;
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
        turnHint: getAndroidLocalTurnHint(),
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
    if (nearby && nearby.handleWsMessage(msg)) {
      return;
    }

    switch (msg.type) {
      case 'room-reattached': {
        if (msg.peerDevice) state.peerDeviceName = msg.peerDevice;
        break;
      }

      case 'room-joined': {
        state.roomCode = msg.room;
        updateRoomDisplay(msg.room);
        if (msg.peerTurnHint) {
          p2p.addPeerIceServer(msg.peerTurnHint);
        }
        if (msg.peers === 2) {
          state.peerDeviceName = msg.peerDevice || 'Peer Device';
          if (!p2p.isConnected()) {
            setConnectionState('pairing');
            await p2p.startConnection(msg.role === 'initiator' ? 'initiator' : 'responder');
          }
        } else if (!p2p.isConnected()) {
          setConnectionState('waiting');
        }
        break;
      }

      case 'peer-joined': {
        state.peerDeviceName = msg.peerDevice || 'Peer Device';
        if (msg.peerTurnHint) {
          p2p.addPeerIceServer(msg.peerTurnHint);
        }
        showToast(`${state.peerDeviceName} joined room ${msg.room}. Pairing…`, 'info');
        setConnectionState('pairing');
        await p2p.startConnection('initiator');
        break;
      }

      case 'offer': {
        if (msg.peerDevice) state.peerDeviceName = msg.peerDevice;
        if (msg.peerTurnHint && p2p.addPeerIceServer(msg.peerTurnHint) && p2p.pc && !p2p.isConnected()) {
          // Recreate PC inside handleOffer so the newly received peerTurnHint is actually included
          p2p.resetPeerConnection();
        }
        setConnectionState('pairing');
        await p2p.handleOffer(msg.sdp);
        break;
      }

      case 'answer': {
        if (msg.peerDevice) state.peerDeviceName = msg.peerDevice;
        if (msg.peerTurnHint) {
          p2p.addPeerIceServer(msg.peerTurnHint);
        }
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
let nearby = null;

function renderNearbyDevices(devices = [], networkTag = '') {
  if (!el.nearbyDevicesList) return;
  el.nearbyCountBadge.textContent = String(devices.length);

  if (nearby?.mode === 'bluetooth') {
    el.nearbyDevicesList.classList.add('hidden');
    return;
  }
  el.nearbyDevicesList.classList.remove('hidden');

  if (devices.length === 0) {
    el.nearbyDevicesList.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'nearby-empty';
    empty.textContent = nearby?.mode === 'hotspot'
      ? 'No other FileDragy device found on this Hotspot yet. Open FileDragy on both devices and tap Scan.'
      : `Scanning for devices on your network${networkTag ? ` (${networkTag})` : ''}… Open FileDragy on the other device.`;
    el.nearbyDevicesList.appendChild(empty);
    return;
  }

  el.nearbyDevicesList.innerHTML = '';
  for (const dev of devices) {
    const card = document.createElement('div');
    card.className = `nearby-device-card${dev.busy ? ' is-busy' : ''}`;
    card.setAttribute('role', 'listitem');

    const iconSvg = dev.deviceKind === 'mobile'
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="2" width="12" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>';

    const statusLabel = dev.busy ? 'Busy · Connected (1/1)' : `${dev.mode || 'wifi'} · Available`;
    const btnDisabled = dev.busy || state.connectionState === 'connected' ? 'disabled' : '';
    const btnText = dev.busy ? 'Busy' : 'Request';

    card.innerHTML = `
      <div class="nearby-dev-info">
        <div class="nearby-dev-icon" aria-hidden="true">${iconSvg}</div>
        <div class="nearby-dev-text">
          <div class="nearby-dev-name">${escapeHtml(dev.deviceName)}</div>
          <div class="nearby-dev-meta${dev.busy ? ' is-busy-label' : ''}">${escapeHtml(statusLabel)}</div>
        </div>
      </div>
      <button type="button" class="btn btn-primary btn-xs" data-pair-id="${escapeHtml(dev.clientId)}" ${btnDisabled}>${btnText}</button>
    `;
    el.nearbyDevicesList.appendChild(card);
  }
}

function renderBluetoothDevices(devices = [], btStatus = {}) {
  if (!el.bluetoothDeviceList || !el.bluetoothStatusText) return;
  el.bluetoothDeviceList.innerHTML = '';

  if (!btStatus.native) {
    el.bluetoothStatusText.textContent = 'Direct Bluetooth scanning works inside the FileDragy Android App. On web browsers, use Wi-Fi or Hotspot for fast P2P transfers.';
    el.scanBtBtn?.classList.add('hidden');
    el.openBtSettingsBtn?.classList.add('hidden');
    el.shareBtFileBtn?.classList.add('hidden');
    return;
  }

  el.scanBtBtn?.classList.remove('hidden');
  el.openBtSettingsBtn?.classList.remove('hidden');
  el.shareBtFileBtn?.classList.remove('hidden');

  if (!btStatus.supported) {
    el.bluetoothStatusText.textContent = 'Bluetooth is not supported on this device.';
    return;
  }
  if (!btStatus.enabled) {
    el.bluetoothStatusText.textContent = 'Bluetooth is turned off. Tap BT Settings to enable Bluetooth, then tap Scan Paired.';
    return;
  }
  if (devices.length === 0) {
    el.bluetoothStatusText.textContent = 'No paired Bluetooth devices found yet. Pair in BT Settings, then tap Send via Bluetooth.';
    return;
  }

  el.bluetoothStatusText.textContent = `${devices.length} paired Bluetooth device${devices.length === 1 ? '' : 's'}. Tap Send via Bluetooth to share any file.`;
  for (const dev of devices) {
    const card = document.createElement('div');
    card.className = 'nearby-device-card';
    card.innerHTML = `
      <div class="nearby-dev-info">
        <div class="nearby-dev-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6.5 6.5 17.5 17.5 12 23 12 1 17.5 6.5 6.5 17.5"/></svg>
        </div>
        <div class="nearby-dev-text">
          <div class="nearby-dev-name">${escapeHtml(dev.name || 'Bluetooth Device')}</div>
          <div class="nearby-dev-meta">${escapeHtml(dev.address || 'Paired')}</div>
        </div>
      </div>
      <button type="button" class="btn btn-neu btn-xs" data-bt-send="1">Send</button>
    `;
    el.bluetoothDeviceList.appendChild(card);
  }
}

function showPinSentModal(req) {
  clearInterval(state.pinCountdownInterval);
  el.pinSentTarget.textContent = req.toName || 'Peer Device';
  el.pinSentDigits.textContent = req.pin || '----';
  el.pinSentModal?.classList.remove('hidden');

  const tick = () => {
    const secs = Math.max(0, Math.ceil(((req.expiresAt || Date.now() + 60000) - Date.now()) / 1000));
    el.pinSentTimer.textContent = secs > 0 ? `Expires in ${secs}s` : 'Request expired';
    if (secs <= 0) {
      clearInterval(state.pinCountdownInterval);
    }
  };
  tick();
  state.pinCountdownInterval = setInterval(tick, 1000);
}

function hidePinSentModal() {
  clearInterval(state.pinCountdownInterval);
  el.pinSentModal?.classList.add('hidden');
}

function showPinIncomingModal(req) {
  state.activeIncomingPinReq = req;
  el.pinIncomingFrom.textContent = req.fromName || 'Peer Device';
  el.pinVerifyInput.value = '';
  el.pinVerifyError.textContent = '';
  el.pinVerifyError.classList.add('hidden');
  el.pinIncomingModal?.classList.remove('hidden');
  setTimeout(() => el.pinVerifyInput?.focus(), 120);
  if (typeof navigator.vibrate === 'function') navigator.vibrate([20, 40, 20]);
}

function hidePinIncomingModal() {
  state.activeIncomingPinReq = null;
  el.pinIncomingModal?.classList.add('hidden');
}

function updateHotspotHint() {
  if (!el.hotspotModeHint || !el.hotspotHintText) return;
  const isHotspot = nearby?.mode === 'hotspot';
  el.hotspotModeHint.classList.toggle('hidden', !isHotspot);
  if (!isHotspot) return;

  if (signaling.mode === 'ws') {
    el.hotspotHintText.textContent = 'Local TCP TURN Relay active — Hotspot transfers work even offline with zero internet!';
    el.hotspotOpenIpBtn?.classList.add('hidden');
  } else {
    el.hotspotHintText.textContent = 'Using cloud signaling: if Hotspot blocks P2P, switch to your laptop local IP (npm start).';
    el.hotspotOpenIpBtn?.classList.remove('hidden');
  }
}

nearby = new NearbyDiscoveryClient({
  signaling,
  clientId: state.clientId,
  deviceName: state.deviceName,
  deviceKind: isMobileViewport() ? 'mobile' : 'desktop',
  onDevicesChange: renderNearbyDevices,
  onOutgoingRequest: showPinSentModal,
  onIncomingRequest: showPinIncomingModal,
  onRequestClosed: ({ direction }) => {
    if (direction === 'outgoing' || direction === 'all') hidePinSentModal();
    if (direction === 'incoming' || direction === 'all') hidePinIncomingModal();
  },
  onPinError: (message) => {
    el.pinVerifyError.textContent = message;
    el.pinVerifyError.classList.remove('hidden');
    el.pinVerifyInput.select();
  },
  onPairApproved: ({ roomCode, peerId, peerName }) => {
    hidePinSentModal();
    hidePinIncomingModal();
    state.peerClientId = peerId || '';
    state.peerDeviceName = peerName || 'Peer Device';
    showToast(`PIN verified! Connecting 1-to-1 with ${state.peerDeviceName}…`, 'success');
    joinRoom(roomCode, false, 'pairing');
  },
  onBluetoothDevices: renderBluetoothDevices,
  onError: (msg) => showToast(msg, 'error'),
});

const completedCelebratedIds = new Set();
const receivedPreviewUrls = new Map();

const p2p = new P2PFileTransfer({
  signaling,
  getAutoAccept: () => el.autoAcceptToggle.checked,
  onStateChange: (nextState) => {
    const wasConnected = state.connectionState === 'connected';
    setConnectionState(nextState);
    signaling.setP2pConnected(nextState === 'connected');
    if (nextState === 'connected') {
      nearby?.setBusy(true, state.peerClientId);
      if (!wasConnected) {
        playConnectionVibe({ peerName: state.peerDeviceName, deviceName: state.deviceName });
      }
      showToast(`Connected P2P to ${state.peerDeviceName}!`, 'success');
      edgeController?.onPeerConnected(state.peerDeviceName, p2p.role === 'initiator');
    } else if (nextState === 'waiting' || nextState === 'disconnected') {
      if (wasConnected) {
        const oldPeerId = state.peerClientId;
        const oldPeerName = state.peerDeviceName;
        state.peerClientId = '';
        playDisconnectVibe({ peerName: oldPeerName, deviceName: state.deviceName });
        nearby?.notifyDisconnect(oldPeerId);
      } else {
        nearby?.setBusy(false, '');
      }
      edgeController?.onPeerDisconnected();
    }
  },
  onPairingStage: (stageText) => {
    if (state.connectionState === 'pairing' && el.dropZoneSubtitle) {
      el.dropZoneSubtitle.textContent = stageText;
    }
  },
  onTransferUpdate: (tx) => {
    renderTransferItem(tx);
    edgeController?.handleTransferUpdate(tx);
    if (tx.status === 'completed' && !completedCelebratedIds.has(tx.id)) {
      completedCelebratedIds.add(tx.id);
      const previewUrl = receivedPreviewUrls.get(tx.id) || '';
      receivedPreviewUrls.delete(tx.id);
      playTransferCelebration({
        fileName: tx.fileName,
        mimeType: tx.mimeType,
        direction: tx.direction,
        previewUrl,
      });
    }
  },
  onIncomingOffer: (offer) => {
    showIncomingOfferBanner(offer);
    showToast(`Incoming file: ${offer.fileName} (${formatBytes(offer.fileSize)})`, 'info');
  },
  onEdgeEvent: (msg) => {
    edgeController?.handleRemoteEdgeEvent(msg);
  },
  onReceivePreview: (preview) => {
    if (preview?.id && preview?.previewUrl) {
      receivedPreviewUrls.set(preview.id, preview.previewUrl);
    }
    edgeController?.handleReceivePreview(preview);
  },
  onError: (message, meta) => {
    showToast(message, 'error');
    if (meta?.fatalIce) {
      if (el.dropZoneTitle) el.dropZoneTitle.textContent = meta.title || 'Hotspot / NAT blocked direct P2P';
      if (el.dropZoneSubtitle) el.dropZoneSubtitle.textContent = message;
      el.retryPairBtn?.classList.remove('hidden');
    }
  },
});

edgeController = new EdgeTransferController({
  p2p,
  elements: el,
  getPeerName: () => state.peerDeviceName || 'Peer Device',
  showToast,
});

function updateRoomDisplay(code) {
  if (el.roomCodeDisplay) {
    el.roomCodeDisplay.textContent = code;
  }
  const url = new URL(window.location.href);
  url.searchParams.set('room', code);
  window.history.replaceState({}, '', url.toString());
  renderQrCode();
}

function joinRoom(rawCode, notify = false, initialState = 'waiting') {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) {
    showToast('Room code must be 6 letters/numbers.', 'error');
    return;
  }

  p2p.resetPeerConnection();
  state.roomCode = code;
  updateRoomDisplay(code);
  setConnectionState(initialState);

  signaling.send({
    type: 'join',
    room: code,
    clientId: state.clientId,
    deviceName: state.deviceName,
    turnHint: getAndroidLocalTurnHint(),
  });

  if (notify) {
    showToast(`Joined room ${code}`, 'info');
  }
}

// Event Listeners — Nearby Available Devices & Permanent Device Name
if (el.myDeviceNameInput) {
  el.myDeviceNameInput.value = state.deviceName;
  const saveDeviceName = (showFeedback = false) => {
    const cleaned = el.myDeviceNameInput.value.trim().slice(0, 32);
    if (!cleaned) {
      el.myDeviceNameInput.value = state.deviceName;
      if (showFeedback) showToast('Enter a valid device name.', 'error');
      return;
    }
    state.deviceName = cleaned;
    el.myDeviceNameInput.value = cleaned;
    try {
      localStorage.setItem('filedragy_device_name', cleaned);
    } catch {
      // Ignore
    }
    try {
      if (typeof window !== 'undefined' && window.AndroidFileDragy && typeof window.AndroidFileDragy.saveDeviceName === 'function') {
        window.AndroidFileDragy.saveDeviceName(cleaned);
      }
    } catch {
      // Ignore
    }
    nearby?.setDeviceName(cleaned);
    if (showFeedback) {
      showToast(`Device name saved as "${cleaned}"`, 'success');
      if (el.saveDeviceNameBtn) {
        el.saveDeviceNameBtn.textContent = 'Saved ✓';
        setTimeout(() => {
          if (el.saveDeviceNameBtn) el.saveDeviceNameBtn.textContent = 'Save';
        }, 1500);
      }
    }
  };
  el.saveDeviceNameBtn?.addEventListener('click', () => saveDeviceName(true));
  el.myDeviceNameInput.addEventListener('blur', () => saveDeviceName(false));
  el.myDeviceNameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveDeviceName(true);
      el.myDeviceNameInput.blur();
    }
  });
}

el.scanNearbyBtn?.addEventListener('click', () => {
  nearby?.refreshNow();
  showToast('Scanning nearby devices…', 'info');
});

el.transportTabs.forEach((tab) => {
  tab.addEventListener('click', () => {
    const mode = tab.getAttribute('data-transport');
    el.transportTabs.forEach((t) => {
      const active = t === tab;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', String(active));
    });
    const isBt = mode === 'bluetooth';
    el.bluetoothPanel?.classList.toggle('hidden', !isBt);
    el.nearbyDevicesList?.classList.toggle('hidden', isBt);
    nearby?.setMode(mode);
    updateHotspotHint();
  });
});

el.hotspotOpenIpBtn?.addEventListener('click', () => {
  el.offlineHostForm?.classList.remove('hidden');
  el.offlineHostInput?.focus();
});

el.nearbyDevicesList?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-pair-id]');
  if (!btn || btn.disabled) return;
  const targetId = btn.getAttribute('data-pair-id');
  nearby?.requestPair(targetId);
});

el.bluetoothDeviceList?.addEventListener('click', (e) => {
  if (e.target.closest('[data-bt-send]')) {
    nearby?.shareViaBluetooth();
  }
});

el.scanBtBtn?.addEventListener('click', () => nearby?.scanBluetooth());
el.openBtSettingsBtn?.addEventListener('click', () => nearby?.openBluetoothSettings());
el.shareBtFileBtn?.addEventListener('click', () => nearby?.shareViaBluetooth());

el.cancelPinRequestBtn?.addEventListener('click', () => {
  nearby?.cancelOutgoingRequest();
});

el.declinePinBtn?.addEventListener('click', () => {
  if (state.activeIncomingPinReq?.requestId) {
    nearby?.declineRequest(state.activeIncomingPinReq.requestId);
  } else {
    hidePinIncomingModal();
  }
});

el.pinVerifyInput?.addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
  el.pinVerifyError?.classList.add('hidden');
});

el.pinVerifyForm?.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!state.activeIncomingPinReq?.requestId) return;
  nearby?.verifyPin(state.activeIncomingPinReq.requestId, el.pinVerifyInput.value);
});

// Event Listeners (guarded for removed QR/Room Code tiles)
el.newRoomBtn?.addEventListener('click', () => {
  joinRoom(generateRoomCode(), true);
});

el.copyCodeBtn?.addEventListener('click', async () => {
  const ok = await copyToClipboard(state.roomCode);
  showToast(ok ? `Copied room code ${state.roomCode}` : 'Unable to copy room code', ok ? 'success' : 'error');
});

el.copyLinkBtn?.addEventListener('click', async () => {
  const url = getShareUrl();
  const ok = await copyToClipboard(url);
  showToast(ok ? 'Copied pairing link to clipboard' : 'Unable to copy pairing link', ok ? 'success' : 'error');
});

el.lanAddressSelect?.addEventListener('change', (e) => {
  state.selectedShareOrigin = e.target.value;
  renderQrCode();
});

el.joinRoomForm?.addEventListener('submit', (e) => {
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

el.joinRoomInput?.addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6);
});

el.disconnectPeerBtn.addEventListener('click', () => {
  const wasConnected = state.connectionState === 'connected' || p2p.isConnected();
  const oldPeerId = state.peerClientId;
  const oldPeerName = state.peerDeviceName;
  state.peerClientId = '';

  p2p.notifyPeerDisconnect();
  signaling.send({ type: 'leave' });
  nearby?.notifyDisconnect(oldPeerId);
  if (wasConnected) {
    playDisconnectVibe({ peerName: oldPeerName, deviceName: state.deviceName });
  }
  joinRoom(generateRoomCode());
  showToast('Disconnected. Both devices are now available to pair again.', 'info');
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
    showToast('Select an available device and verify the 4-digit PIN first.', 'info');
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

// Offline Wi-Fi / Hotspot Direct Connect (Zero Internet Mode)
try {
  const savedHost = localStorage.getItem('filedragy_offline_host');
  if (savedHost && el.offlineHostInput) {
    el.offlineHostInput.value = savedHost;
  }
} catch {
  // Ignore storage restrictions
}

el.offlineToggleBtn?.addEventListener('click', () => {
  el.offlineHostForm?.classList.toggle('hidden');
  if (!el.offlineHostForm?.classList.contains('hidden')) {
    el.offlineHostInput?.focus();
  }
});

el.offlineHostForm?.addEventListener('submit', (e) => {
  e.preventDefault();
  const raw = (el.offlineHostInput?.value || '').trim();
  if (!raw) {
    showToast('Enter your laptop Wi-Fi IP (e.g. 10.128.24.231:3000)', 'error');
    return;
  }
  const normalized = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const targetUrl = new URL(normalized);
    if (!targetUrl.port && targetUrl.protocol === 'http:') {
      targetUrl.port = '3000';
    }
    try {
      localStorage.setItem('filedragy_offline_host', targetUrl.host);
    } catch {
      // Ignore
    }
    showToast(`Switching to offline server ${targetUrl.host}…`, 'info');
    window.location.href = targetUrl.origin;
  } catch {
    showToast('Invalid IP address format. Example: 10.128.24.231:3000', 'error');
  }
});

// Register Service Worker for offline shell support
if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// In-App HD Autofocus Camera QR Scanner (Android App & Mobile Chrome)
let qrScanStream = null;
let qrScanTimer = null;
let qrCameraList = [];
let qrActiveCameraIdx = 0;
let qrTorchOn = false;
let qrScanHandled = false;
const qrOffscreenCanvas = document.createElement('canvas');
const qrOffscreenCtx = qrOffscreenCanvas.getContext('2d', { willReadFrequently: true });

function isSameVercelBackend(originA, originB) {
  try {
    const a = new URL(originA).hostname.toLowerCase();
    const b = new URL(originB).hostname.toLowerCase();
    const isFdVercel = (h) => h.endsWith('.vercel.app') && h.startsWith('filedragy');
    return isFdVercel(a) && isFdVercel(b);
  } catch {
    return false;
  }
}

function parseQrTarget(rawValue) {
  const text = String(rawValue || '').trim();
  if (/^[A-Za-z0-9]{6}$/.test(text)) {
    return { code: text.toUpperCase(), fullUrl: null };
  }
  try {
    const parsed = new URL(text);
    const param = (parsed.searchParams.get('room') || '').trim().toUpperCase();
    if (/^[A-Z0-9]{6}$/.test(param)) {
      return { code: param, fullUrl: parsed };
    }
  } catch {
    const match = text.match(/[?&]room=([A-Za-z0-9]{6})/i);
    if (match) return { code: match[1].toUpperCase(), fullUrl: null };
  }
  return null;
}

function handleDecodedQr(rawValue) {
  if (qrScanHandled) return true;
  const target = parseQrTarget(rawValue);
  if (!target) return false;
  qrScanHandled = true;

  if (typeof navigator.vibrate === 'function') navigator.vibrate(35);
  stopQrScanner();

  // If QR points to a DIFFERENT FileDragy host (e.g. laptop's local Wi-Fi IP with local TURN),
  // switch straight to that host so both devices share the exact same signaling server.
  // Same Vercel backend aliases (e.g. filedragy.vercel.app vs project preview alias) join in-place!
  if (
    target.fullUrl &&
    (target.fullUrl.protocol === 'http:' || target.fullUrl.protocol === 'https:') &&
    target.fullUrl.origin !== window.location.origin &&
    !isSameVercelBackend(target.fullUrl.origin, window.location.origin)
  ) {
    showToast(`Connecting to ${target.fullUrl.host} (Room ${target.code})…`, 'info');
    window.location.href = target.fullUrl.toString();
    return true;
  }

  joinRoom(target.code, true);
  return true;
}

function stopCurrentQrTrack() {
  if (qrScanTimer) {
    clearTimeout(qrScanTimer);
    qrScanTimer = null;
  }
  if (qrScanStream) {
    qrScanStream.getTracks().forEach((t) => t.stop());
    qrScanStream = null;
  }
  qrTorchOn = false;
  el.torchQrBtn?.classList.remove('is-active');
}

function stopQrScanner() {
  stopCurrentQrTrack();
  if (el.qrScannerVideo) {
    el.qrScannerVideo.srcObject = null;
  }
  el.qrScannerModal?.classList.add('hidden');
}

async function applyCameraAutofocus(track, triggerSingleShot = false) {
  if (!track || typeof track.getCapabilities !== 'function') return;
  try {
    const caps = track.getCapabilities();
    if (Array.isArray(caps.focusMode)) {
      if (triggerSingleShot && caps.focusMode.includes('single-shot')) {
        await track.applyConstraints({ advanced: [{ focusMode: 'single-shot' }] });
      }
      if (caps.focusMode.includes('continuous')) {
        await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
      }
    }
    if (caps.zoom && caps.zoom.min <= 1.2 && caps.zoom.max >= 1.5 && !triggerSingleShot) {
      // Slight 1.25x zoom keeps phone slightly farther from screen so rear lens stays razor-sharp
      await track.applyConstraints({ advanced: [{ zoom: 1.25 }] }).catch(() => {});
    }
    el.torchQrBtn?.classList.toggle('hidden', !caps.torch);
  } catch {
    // Ignore unsupported camera constraints
  }
}

function rankRearCameras(devices) {
  const videos = devices.filter((d) => d.kind === 'videoinput');
  const rear = videos.filter((d) => /back|rear|environment/i.test(d.label));
  const pool = rear.length > 0 ? rear : videos;

  // Prefer main wide-angle autofocus lens; push blurry fixed-focus macro/ultra-wide/depth lenses last
  return [...pool].sort((a, b) => {
    const score = (label) => {
      const l = (label || '').toLowerCase();
      let s = 50;
      if (l.includes('camera2 0') || l.includes('main') || l.includes('back camera')) s -= 20;
      if (l.includes('ultra') || l.includes('macro') || l.includes('depth') || l.includes('tele') || l.includes('0.5')) s += 35;
      return s;
    };
    return score(a.label) - score(b.label);
  });
}

async function openQrCameraStream(deviceId = null) {
  stopCurrentQrTrack();

  const videoConstraints = deviceId
    ? {
        deviceId: { exact: deviceId },
        width: { ideal: 1920, min: 1280 },
        height: { ideal: 1080, min: 720 },
      }
    : {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920, min: 1280 },
        height: { ideal: 1080, min: 720 },
      };

  try {
    qrScanStream = await navigator.mediaDevices.getUserMedia({
      video: videoConstraints,
      audio: false,
    });
  } catch {
    // Fallback if strict HD constraints are rejected by a device
    qrScanStream = await navigator.mediaDevices.getUserMedia({
      video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'environment' },
      audio: false,
    });
  }

  el.qrScannerVideo.srcObject = qrScanStream;
  await el.qrScannerVideo.play();

  const [track] = qrScanStream.getVideoTracks();
  await applyCameraAutofocus(track, false);

  // Discover all rear lenses once permission is granted so user can switch if needed
  if (qrCameraList.length === 0 && navigator.mediaDevices?.enumerateDevices) {
    try {
      const allDevices = await navigator.mediaDevices.enumerateDevices();
      qrCameraList = rankRearCameras(allDevices);
      const currentId = track?.getSettings?.().deviceId;
      const foundIdx = qrCameraList.findIndex((d) => d.deviceId === currentId);
      qrActiveCameraIdx = foundIdx >= 0 ? foundIdx : 0;

      // If browser initially picked a blurry macro/ultra-wide lens, auto-switch to main lens!
      if (!deviceId && qrCameraList.length > 1 && qrActiveCameraIdx !== 0) {
        qrActiveCameraIdx = 0;
        await openQrCameraStream(qrCameraList[0].deviceId);
        return;
      }
      el.switchQrCamBtn?.classList.toggle('hidden', qrCameraList.length <= 1);
    } catch {
      // Ignore enumerateDevices error
    }
  }

  const nativeDetector = typeof window.BarcodeDetector === 'function'
    ? new window.BarcodeDetector({ formats: ['qr_code'] })
    : null;
  const hasJsQr = typeof window.jsQR === 'function';

  if (el.qrScannerStatus) {
    el.qrScannerStatus.textContent = 'Align laptop QR code inside the frame (hold 20–30 cm away)';
  }

  const scanTick = async () => {
    if (!qrScanStream) return;
    const video = el.qrScannerVideo;

    if (video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      // 1. Try native BarcodeDetector first if available
      if (nativeDetector) {
        try {
          const codes = await nativeDetector.detect(video);
          for (const item of codes) {
            if (handleDecodedQr(item.rawValue)) return;
          }
        } catch {
          // Fall through to universal jsQR decoder
        }
      }

      // 2. Universal jsQR fallback (works in 100% of Android System WebViews!)
      if (hasJsQr && qrOffscreenCtx) {
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        const cropSize = Math.min(vw, vh);
        const sx = Math.floor((vw - cropSize) / 2);
        const sy = Math.floor((vh - cropSize) / 2);
        const targetDim = Math.min(640, cropSize);

        if (qrOffscreenCanvas.width !== targetDim || qrOffscreenCanvas.height !== targetDim) {
          qrOffscreenCanvas.width = targetDim;
          qrOffscreenCanvas.height = targetDim;
        }
        qrOffscreenCtx.drawImage(video, sx, sy, cropSize, cropSize, 0, 0, targetDim, targetDim);
        const imageData = qrOffscreenCtx.getImageData(0, 0, targetDim, targetDim);
        const decoded = window.jsQR(imageData.data, targetDim, targetDim, {
          inversionAttempts: 'attemptBoth',
        });
        if (decoded && decoded.data && handleDecodedQr(decoded.data)) {
          return;
        }
      }
    }

    qrScanTimer = setTimeout(scanTick, 130);
  };

  qrScanTimer = setTimeout(scanTick, 150);
}

async function startQrScanner() {
  if (!navigator.mediaDevices?.getUserMedia) {
    showToast('Camera access requires HTTPS or the installed Android app.', 'error');
    return;
  }

  qrScanHandled = false;
  qrCameraList = [];
  qrActiveCameraIdx = 0;
  el.switchQrCamBtn?.classList.add('hidden');
  el.torchQrBtn?.classList.add('hidden');
  el.qrScannerModal?.classList.remove('hidden');
  if (el.qrScannerStatus) el.qrScannerStatus.textContent = 'Starting HD autofocus camera…';

  try {
    await openQrCameraStream(null);
  } catch {
    if (el.qrScannerStatus) {
      el.qrScannerStatus.textContent = 'Camera permission denied. Enter the 6-char room code manually.';
    }
    showToast('Camera permission denied. You can still pair with the 6-char code.', 'error');
  }
}

el.scanQrBtn?.addEventListener('click', () => startQrScanner());
el.closeQrScannerBtn?.addEventListener('click', () => stopQrScanner());
el.qrScannerModal?.addEventListener('click', (e) => {
  if (e.target === el.qrScannerModal) stopQrScanner();
});

// Tap viewfinder to refocus rear camera
el.qrVideoFrame?.addEventListener('click', async () => {
  const track = qrScanStream?.getVideoTracks?.()[0];
  if (!track) return;
  el.qrFocusRing?.classList.remove('is-pulsing');
  void el.qrFocusRing?.offsetWidth;
  el.qrFocusRing?.classList.add('is-pulsing');
  await applyCameraAutofocus(track, true);
});

// Switch between rear lenses (fixes phones that default to blurry ultra-wide/macro lens)
el.switchQrCamBtn?.addEventListener('click', async () => {
  if (qrCameraList.length <= 1) return;
  qrActiveCameraIdx = (qrActiveCameraIdx + 1) % qrCameraList.length;
  if (el.qrScannerStatus) el.qrScannerStatus.textContent = `Switching lens (${qrActiveCameraIdx + 1}/${qrCameraList.length})…`;
  try {
    await openQrCameraStream(qrCameraList[qrActiveCameraIdx].deviceId);
  } catch {
    showToast('Could not switch camera lens.', 'error');
  }
});

// Toggle rear flashlight for dark rooms
el.torchQrBtn?.addEventListener('click', async () => {
  const track = qrScanStream?.getVideoTracks?.()[0];
  if (!track) return;
  qrTorchOn = !qrTorchOn;
  try {
    await track.applyConstraints({ advanced: [{ torch: qrTorchOn }] });
    el.torchQrBtn.classList.toggle('is-active', qrTorchOn);
  } catch {
    qrTorchOn = false;
  }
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
  const params = new URLSearchParams(window.location.search);
  const urlRoom = (params.get('room') || '').trim().toUpperCase();
  const openedViaLink = /^[A-Z0-9]{6}$/.test(urlRoom);
  const initialRoom = openedViaLink ? urlRoom : generateRoomCode();

  // When opened via QR scan / pairing link, reveal immediately without replaying the 5.2s splash
  if (openedViaLink) {
    const introOverlay = document.getElementById('introSplash');
    const appShell = document.querySelector('.app-shell');
    introOverlay?.classList.add('is-hidden');
    appShell?.classList.add('is-revealed');
  } else {
    playIntroSplash();
  }

  state.roomCode = initialRoom;
  updateRoomDisplay(initialRoom);
  if (openedViaLink) {
    setConnectionState('pairing');
    showToast(`Joining room ${initialRoom}…`, 'info');
  }
  loadNetworkInfo();

  const runtimeConfig = await loadRuntimeConfig();
  if (runtimeConfig) {
    if (runtimeConfig.signalingMode) {
      signaling.setMode(runtimeConfig.signalingMode);
    }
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
  updateHotspotHint();
  nearby?.start();
}

init();
