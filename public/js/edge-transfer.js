import {
  createTransferId,
  formatBytes,
  formatSpeed,
  isMobileViewport,
  escapeHtml,
} from './utils.js';

const HOLD_DELAY_MS = 200;
const HOLD_MOVE_TOLERANCE_PX = 12;
const EDGE_TRIGGER_PX = 48;
const DESKTOP_EDGE_TRIGGER_PX = 76;
const EDGE_PROXIMITY_RANGE_PX = 240;
const HOVER_THROTTLE_MS = 35;
const RING_RADIUS = 24;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function mirrorEdge(edge) {
  if (edge === 'right') return 'left';
  if (edge === 'left') return 'right';
  return 'top';
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function getEdgeLabel(edge) {
  if (edge === 'left') return 'Left';
  if (edge === 'right') return 'Right';
  return 'Top';
}

function getFileBadgeText(fileName, mimeType) {
  const mime = (mimeType || '').toLowerCase();
  if (mime.startsWith('video/')) return 'VIDEO';
  if (mime.startsWith('audio/')) return 'AUDIO';
  if (mime.includes('pdf')) return 'PDF';
  if (mime.includes('zip') || mime.includes('rar') || mime.includes('tar') || mime.includes('7z')) return 'ZIP';
  const ext = (fileName || '').split('.').pop();
  if (ext && ext.length <= 5 && ext !== fileName) return ext.toUpperCase();
  return 'FILE';
}

/**
 * Bidirectional "Hold & Drag-to-Edge" cross-screen transfer controller.
 * - Device position alignment (Left / Top / Right) with automatic peer mirroring
 * - Visual local media gallery using URL.createObjectURL (zero server upload)
 * - 200ms Hold + 60fps translate3d drag-to-edge gesture with haptics & neon Edge Portal
 * - Real-time cross-screen sync events (edge-align, edge-hover, edge-release, transfer-start)
 * - Floating edge receiving card with live SVG progress ring + image preview reveal & cleanup
 * - Bidirectional Desktop OS file drag-to-edge -> Mobile slide-in transfer
 */
export class EdgeTransferController {
  constructor({ p2p, elements, getPeerName, showToast }) {
    this.p2p = p2p;
    this.el = elements;
    this.getPeerName = getPeerName;
    this.showToast = showToast;

    // Default physical alignment: Mobile assumes Laptop is on Right; Desktop assumes Mobile is on Left
    this.targetEdge = isMobileViewport() ? 'right' : 'left';
    this.galleryItems = new Map(); // id -> { id, file, objectUrl, isImage, isVideo }
    this.incomingCards = new Map(); // transferId -> { el, edge, previewUrl, dismissTimer }

    // Active pointer drag state
    this.dragState = null;
    this.lastHoverSentAt = 0;

    // Desktop OS external file drag-to-edge state
    this.osDragArmed = false;
    this.osDragActive = false;
    this.osDragLastAxisRatio = 0.5;
    this.osDragDepth = 0;

    // Bound window listeners for clean teardown
    this.boundOnWindowDragEnter = this.onWindowDragEnter.bind(this);
    this.boundOnWindowDragOver = this.onWindowDragOver.bind(this);
    this.boundOnWindowDragLeave = this.onWindowDragLeave.bind(this);
    this.boundOnWindowDrop = this.onWindowDrop.bind(this);

    this.bindUI();
    this.renderAlignmentUI();
  }

  bindUI() {
    // Edge alignment segmented buttons
    this.el.edgeButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const edge = btn.dataset.edge;
        if (edge === 'left' || edge === 'right' || edge === 'top') {
          this.setTargetEdge(edge, true);
        }
      });
    });

    // Add photos/files to local staging gallery
    this.el.addGalleryBtn?.addEventListener('click', () => {
      this.el.galleryInput?.click();
    });

    this.el.galleryInput?.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        this.addFilesToGallery(e.target.files);
        e.target.value = '';
      }
    });

    this.el.clearGalleryBtn?.addEventListener('click', () => {
      this.clearGallery();
    });

    // Allow dropping files directly onto the gallery card to stage them
    this.el.galleryCard?.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      this.el.galleryCard.classList.add('is-staging-hover');
    });

    this.el.galleryCard?.addEventListener('dragleave', () => {
      this.el.galleryCard.classList.remove('is-staging-hover');
    });

    this.el.galleryCard?.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      e.stopPropagation();
      this.el.galleryCard.classList.remove('is-staging-hover');
      this.resetOsDragState();
      this.addFilesToGallery(e.dataTransfer.files);
    });

    // Bidirectional Desktop OS File Drag-to-Edge listeners (capture phase so edge drop takes priority!)
    window.addEventListener('dragenter', this.boundOnWindowDragEnter, true);
    window.addEventListener('dragover', this.boundOnWindowDragOver, true);
    window.addEventListener('dragleave', this.boundOnWindowDragLeave, true);
    window.addEventListener('drop', this.boundOnWindowDrop, true);
  }

  /**
   * Called when WebRTC DataChannel opens.
   */
  onPeerConnected(peerName, isInitiator) {
    this.updateAlignmentHeading(peerName);
    this.el.edgeSection?.classList.remove('is-offline');

    // Sync initial edge alignment once from mobile (or initiator) so both devices auto-mirror
    if (isMobileViewport() || isInitiator) {
      setTimeout(() => {
        if (this.p2p.isConnected()) {
          this.p2p.sendEdgeEvent({ type: 'edge-align', edge: this.targetEdge });
        }
      }, 120);
    }
  }

  onPeerDisconnected() {
    this.updateAlignmentHeading(null);
    this.el.edgeSection?.classList.add('is-offline');
    this.hideEdgePortal();
    this.resetOsDragState();
    this.cancelActiveDrag(false);
    // Clean up any unfinished incoming edge cards
    for (const [id, card] of this.incomingCards.entries()) {
      if (!card.completed) {
        this.dismissIncomingCard(id);
      }
    }
  }

  updateAlignmentHeading(peerName) {
    if (!this.el.edgeAlignLabel) return;
    if (peerName) {
      this.el.edgeAlignLabel.textContent = `${peerName} is on my:`;
    } else {
      this.el.edgeAlignLabel.textContent = isMobileViewport() ? 'Laptop is on my:' : 'Mobile is on my:';
    }
  }

  setTargetEdge(edge, broadcast = false) {
    if (edge !== 'left' && edge !== 'right' && edge !== 'top') return;
    this.targetEdge = edge;
    this.renderAlignmentUI();

    if (broadcast && this.p2p.isConnected()) {
      this.p2p.sendEdgeEvent({ type: 'edge-align', edge });
    }
  }

  renderAlignmentUI() {
    this.el.edgeButtons.forEach((btn) => {
      const active = btn.dataset.edge === this.targetEdge;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    if (this.el.edgeHintText) {
      const edgeName = getEdgeLabel(this.targetEdge);
      const arrow = this.targetEdge === 'right' ? '→' : this.targetEdge === 'left' ? '←' : '↑';
      this.el.edgeHintText.textContent = isMobileViewport()
        ? `Hold any item 0.2s & slide to the ${edgeName} edge ${arrow}`
        : `Hold & drag thumbnails—or drop files—to the ${edgeName} edge ${arrow}`;
    }

    // Update directional cues on staged thumbnails
    const arrow = this.targetEdge === 'right' ? '→' : this.targetEdge === 'left' ? '←' : '↑';
    this.el.galleryGrid?.querySelectorAll('.gallery-edge-cue').forEach((badge) => {
      badge.textContent = `Hold ${arrow}`;
    });
  }

  /* ============================================================
     Local Visual Gallery (Zero Server Upload via ObjectURL)
     ============================================================ */
  addFilesToGallery(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    this.el.galleryEmpty?.classList.add('hidden');
    this.el.clearGalleryBtn?.classList.remove('hidden');

    for (const file of files) {
      const id = createTransferId();
      const mime = (file.type || '').toLowerCase();
      const isImage = mime.startsWith('image/');
      const isVideo = mime.startsWith('video/');
      const objectUrl = isImage || isVideo ? URL.createObjectURL(file) : null;

      const entry = { id, file, objectUrl, isImage, isVideo };
      this.galleryItems.set(id, entry);
      this.renderGalleryCard(entry);
    }

    this.updateGalleryCount();
  }

  renderGalleryCard(entry) {
    const card = document.createElement('div');
    card.className = 'gallery-thumb';
    card.dataset.galleryId = entry.id;
    card.setAttribute('role', 'listitem');

    const arrow = this.targetEdge === 'right' ? '→' : this.targetEdge === 'left' ? '←' : '↑';
    let mediaMarkup = '';

    if (entry.isImage && entry.objectUrl) {
      mediaMarkup = `<img src="${entry.objectUrl}" alt="${escapeHtml(entry.file.name)}" draggable="false" loading="lazy" />`;
    } else if (entry.isVideo && entry.objectUrl) {
      mediaMarkup = `
        <video src="${entry.objectUrl}" muted playsinline preload="metadata" draggable="false"></video>
        <span class="gallery-media-tag">VIDEO</span>
      `;
    } else {
      const badge = getFileBadgeText(entry.file.name, entry.file.type);
      mediaMarkup = `
        <div class="gallery-file-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
          </svg>
          <span>${escapeHtml(badge)}</span>
        </div>
      `;
    }

    card.innerHTML = `
      <div class="gallery-media">${mediaMarkup}</div>
      <div class="gallery-hold-ring" aria-hidden="true"></div>
      <span class="gallery-edge-cue">Hold ${arrow}</span>
      <button type="button" class="gallery-remove-btn" aria-label="Remove item" title="Remove">×</button>
      <div class="gallery-caption">
        <span class="gallery-name" title="${escapeHtml(entry.file.name)}">${escapeHtml(entry.file.name)}</span>
        <span class="gallery-size">${formatBytes(entry.file.size)}</span>
      </div>
    `;

    // Remove button revokes ObjectURL immediately
    card.querySelector('.gallery-remove-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      this.removeGalleryItem(entry.id);
    });

    // Pointer Events for Hold (200ms) + Drag-to-Edge gesture
    card.addEventListener('pointerdown', (e) => this.onThumbPointerDown(e, entry, card));

    this.el.galleryGrid.prepend(card);
  }

  removeGalleryItem(id) {
    const entry = this.galleryItems.get(id);
    if (!entry) return;
    if (entry.objectUrl) {
      URL.revokeObjectURL(entry.objectUrl);
      entry.objectUrl = null;
    }
    this.galleryItems.delete(id);
    this.el.galleryGrid?.querySelector(`[data-gallery-id="${id}"]`)?.remove();
    this.updateGalleryCount();
  }

  clearGallery() {
    for (const entry of this.galleryItems.values()) {
      if (entry.objectUrl) {
        URL.revokeObjectURL(entry.objectUrl);
        entry.objectUrl = null;
      }
    }
    this.galleryItems.clear();
    this.el.galleryGrid?.querySelectorAll('.gallery-thumb').forEach((node) => node.remove());
    this.updateGalleryCount();
  }

  updateGalleryCount() {
    const count = this.galleryItems.size;
    if (this.el.galleryCountBadge) {
      this.el.galleryCountBadge.textContent = String(count);
    }
    this.el.galleryEmpty?.classList.toggle('hidden', count > 0);
    this.el.clearGalleryBtn?.classList.toggle('hidden', count === 0);
  }

  /* ============================================================
     Hold (200ms) & Drag-to-Edge Pointer Gesture (60fps)
     ============================================================ */
  onThumbPointerDown(e, entry, card) {
    // Ignore secondary mouse buttons or remove button clicks
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (e.target.closest('.gallery-remove-btn')) return;

    this.cancelActiveDrag(false);

    const startX = e.clientX;
    const startY = e.clientY;
    const pointerId = e.pointerId;

    const state = {
      entry,
      card,
      pointerId,
      startX,
      startY,
      currentX: startX,
      currentY: startY,
      prevX: startX,
      lifted: false,
      armed: false,
      sent: false,
      ghostEl: null,
      ghostWidth: 0,
      ghostHeight: 0,
      rafId: null,
      holdTimer: null,
      onMove: null,
      onUp: null,
      onCancel: null,
    };

    card.classList.add('is-holding');

    state.onMove = (moveEvt) => {
      if (moveEvt.pointerId !== pointerId) return;
      state.prevX = state.currentX;
      state.currentX = moveEvt.clientX;
      state.currentY = moveEvt.clientY;

      if (!state.lifted) {
        const dist = Math.hypot(state.currentX - state.startX, state.currentY - state.startY);
        if (dist > HOLD_MOVE_TOLERANCE_PX) {
          // Moved too early before 200ms hold completed
          this.cancelActiveDrag(false);
        }
        return;
      }

      moveEvt.preventDefault();
      this.scheduleDragFrame();
    };

    state.onUp = (upEvt) => {
      if (upEvt.pointerId !== pointerId) return;
      if (!state.lifted) {
        this.cancelActiveDrag(false);
        return;
      }

      const { dist, axisRatio } = this.computeEdgeMetrics(upEvt.clientX, upEvt.clientY, this.targetEdge);
      if (dist <= EDGE_TRIGGER_PX + 18) {
        this.triggerEdgeSend(state, axisRatio);
      } else {
        this.springGhostBack(state);
      }
    };

    state.onCancel = (cancelEvt) => {
      if (cancelEvt.pointerId !== pointerId) return;
      this.cancelActiveDrag(true);
    };

    window.addEventListener('pointermove', state.onMove, { passive: false });
    window.addEventListener('pointerup', state.onUp);
    window.addEventListener('pointercancel', state.onCancel);

    state.holdTimer = setTimeout(() => {
      this.liftThumbnail(state);
    }, HOLD_DELAY_MS);

    this.dragState = state;
  }

  liftThumbnail(state) {
    if (!this.dragState || this.dragState !== state) return;

    state.card.classList.remove('is-holding');

    if (!this.p2p.isConnected()) {
      this.showToast('Pair a device first to drag files across edges.', 'info');
      this.cancelActiveDrag(false);
      return;
    }

    state.lifted = true;
    try {
      state.card.setPointerCapture(state.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }

    // Subtle haptic feedback on lift
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(25);
    }

    const rect = state.card.getBoundingClientRect();
    state.ghostWidth = rect.width;
    state.ghostHeight = rect.height;

    const ghost = state.card.cloneNode(true);
    ghost.className = 'gallery-thumb edge-drag-ghost';
    ghost.querySelector('.gallery-remove-btn')?.remove();
    ghost.querySelector('.gallery-hold-ring')?.remove();
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;

    const gx = state.currentX - rect.width / 2;
    const gy = state.currentY - rect.height / 2;
    ghost.style.transform = `translate3d(${gx}px, ${gy}px, 0) scale(1.08)`;
    document.body.appendChild(ghost);

    state.ghostEl = ghost;
    state.card.classList.add('is-dragging-source');

    const { proximity, axisRatio } = this.computeEdgeMetrics(state.currentX, state.currentY, this.targetEdge);
    this.showEdgePortal({
      edge: this.targetEdge,
      proximity: Math.max(0.22, proximity),
      axisRatio,
      armed: false,
      label: `Drag to ${getEdgeLabel(this.targetEdge)} edge → ${this.getPeerName()}`,
      mode: 'send',
    });

    this.sendHoverThrottled({
      active: true,
      edge: this.targetEdge,
      proximity: Math.max(0.22, proximity),
      axisRatio,
      fileName: state.entry.file.name,
      fileSize: state.entry.file.size,
      mimeType: state.entry.file.type || 'application/octet-stream',
    }, true);
  }

  scheduleDragFrame() {
    const state = this.dragState;
    if (!state || !state.lifted || state.sent || state.rafId) return;

    state.rafId = requestAnimationFrame(() => {
      state.rafId = null;
      if (!this.dragState || this.dragState !== state || state.sent) return;

      const gx = state.currentX - state.ghostWidth / 2;
      const gy = state.currentY - state.ghostHeight / 2;
      const vx = state.currentX - state.prevX;
      const tilt = clamp(vx * 0.45, -10, 10);

      if (state.ghostEl) {
        state.ghostEl.style.transform = `translate3d(${gx}px, ${gy}px, 0) scale(1.08) rotate(${tilt.toFixed(1)}deg)`;
      }

      const { dist, proximity, axisRatio } = this.computeEdgeMetrics(state.currentX, state.currentY, this.targetEdge);
      const isArmed = dist <= EDGE_TRIGGER_PX;

      if (isArmed && !state.armed) {
        state.armed = true;
        if (typeof navigator.vibrate === 'function') {
          navigator.vibrate(15);
        }
      } else if (!isArmed) {
        state.armed = false;
      }

      this.showEdgePortal({
        edge: this.targetEdge,
        proximity: Math.max(0.2, proximity),
        axisRatio,
        armed: isArmed,
        label: isArmed
          ? `Beaming to ${this.getPeerName()}!`
          : `Slide to ${getEdgeLabel(this.targetEdge)} edge`,
        mode: 'send',
      });

      this.sendHoverThrottled({
        active: true,
        edge: this.targetEdge,
        proximity: Math.max(0.2, proximity),
        axisRatio,
        fileName: state.entry.file.name,
        fileSize: state.entry.file.size,
        mimeType: state.entry.file.type || 'application/octet-stream',
      }, false);

      // Crossing within 48px of the target edge immediately beams the file across screens!
      if (dist <= EDGE_TRIGGER_PX) {
        this.triggerEdgeSend(state, axisRatio);
      }
    });
  }

  computeEdgeMetrics(clientX, clientY, edge) {
    const w = Math.max(window.innerWidth, 1);
    const h = Math.max(window.innerHeight, 1);

    let dist = w - clientX;
    let axisRatio = clamp(clientY / h, 0.14, 0.86);

    if (edge === 'left') {
      dist = clientX;
      axisRatio = clamp(clientY / h, 0.14, 0.86);
    } else if (edge === 'top') {
      dist = clientY;
      axisRatio = clamp(clientX / w, 0.14, 0.86);
    } else {
      dist = w - clientX;
      axisRatio = clamp(clientY / h, 0.14, 0.86);
    }

    const proximity = clamp(1 - dist / EDGE_PROXIMITY_RANGE_PX, 0.08, 1);
    return { dist: Math.max(0, dist), proximity, axisRatio };
  }

  triggerEdgeSend(state, axisRatio) {
    if (state.sent) return;
    state.sent = true;

    const { entry, card, ghostEl, ghostWidth, ghostHeight } = state;
    this.detachDragListeners(state);
    this.dragState = null;

    // Haptic send confirmation
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate([18, 28, 24]);
    }

    // Animate ghost smoothly flying off the configured edge
    if (ghostEl) {
      let exitX = state.currentX - ghostWidth / 2;
      let exitY = state.currentY - ghostHeight / 2;

      if (this.targetEdge === 'right') exitX = window.innerWidth + 140;
      else if (this.targetEdge === 'left') exitX = -ghostWidth - 140;
      else if (this.targetEdge === 'top') exitY = -ghostHeight - 140;

      ghostEl.classList.add('is-flying-out');
      ghostEl.style.transform = `translate3d(${exitX}px, ${exitY}px, 0) scale(0.86)`;
      ghostEl.style.opacity = '0';
      setTimeout(() => ghostEl.remove(), 320);
    }

    card.classList.remove('is-dragging-source', 'is-holding');
    card.classList.add('is-beamed');
    setTimeout(() => card.classList.remove('is-beamed'), 1100);

    // Pulse portal out cleanly
    this.el.edgePortal?.classList.add('is-firing');
    setTimeout(() => {
      this.el.edgePortal?.classList.remove('is-firing');
      this.hideEdgePortal();
    }, 300);

    // Emit lightweight edge-release sync event & stream via existing 16 KB WebRTC DataChannel
    const transferId = createTransferId();
    this.p2p.sendEdgeEvent({
      type: 'edge-release',
      transferId,
      edge: this.targetEdge,
      axisRatio,
      fileName: entry.file.name,
      fileSize: entry.file.size,
      mimeType: entry.file.type || 'application/octet-stream',
    });

    this.p2p.enqueueFiles([entry.file], { transferIds: [transferId] });
  }

  springGhostBack(state) {
    const { card, ghostEl } = state;
    this.detachDragListeners(state);
    this.dragState = null;

    this.hideEdgePortal();
    this.p2p.sendEdgeEvent({ type: 'edge-hover', active: false });

    if (ghostEl) {
      const rect = card.getBoundingClientRect();
      ghostEl.classList.add('is-returning');
      ghostEl.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0) scale(1)`;
      ghostEl.style.opacity = '0.65';
      setTimeout(() => {
        ghostEl.remove();
        card.classList.remove('is-dragging-source');
      }, 260);
    } else {
      card.classList.remove('is-dragging-source');
    }
  }

  detachDragListeners(state) {
    clearTimeout(state.holdTimer);
    if (state.rafId) cancelAnimationFrame(state.rafId);
    if (state.onMove) window.removeEventListener('pointermove', state.onMove);
    if (state.onUp) window.removeEventListener('pointerup', state.onUp);
    if (state.onCancel) window.removeEventListener('pointercancel', state.onCancel);
    try {
      if (state.card?.hasPointerCapture?.(state.pointerId)) {
        state.card.releasePointerCapture(state.pointerId);
      }
    } catch {
      // Ignore
    }
  }

  cancelActiveDrag(notifyPeer) {
    const state = this.dragState;
    if (!state) return;
    this.detachDragListeners(state);
    state.card?.classList.remove('is-holding', 'is-dragging-source');
    state.ghostEl?.remove();
    this.dragState = null;
    this.hideEdgePortal();
    if (notifyPeer && this.p2p.isConnected()) {
      this.p2p.sendEdgeEvent({ type: 'edge-hover', active: false });
    }
  }

  sendHoverThrottled(payload, force = false) {
    const now = performance.now();
    if (!force && now - this.lastHoverSentAt < HOVER_THROTTLE_MS) return;
    this.lastHoverSentAt = now;
    this.p2p.sendEdgeEvent(payload);
  }

  /* ============================================================
     Bidirectional Desktop -> Mobile: Drag OS File to Edge Portal
     ============================================================ */
  onWindowDragEnter(e) {
    if (!e.dataTransfer?.types?.includes('Files') || !this.p2p.isConnected()) return;
    this.osDragDepth += 1;
    this.osDragActive = true;

    this.showEdgePortal({
      edge: this.targetEdge,
      proximity: 0.35,
      axisRatio: 0.5,
      armed: false,
      label: `Drop at ${getEdgeLabel(this.targetEdge)} edge → ${this.getPeerName()}`,
      mode: 'send',
    });
  }

  onWindowDragOver(e) {
    if (!this.osDragActive || !e.dataTransfer?.types?.includes('Files') || !this.p2p.isConnected()) return;

    const { dist, proximity, axisRatio } = this.computeEdgeMetrics(e.clientX, e.clientY, this.targetEdge);
    const nearEdge = dist <= 180;
    const isArmed = dist <= DESKTOP_EDGE_TRIGGER_PX;

    this.osDragArmed = isArmed;
    this.osDragLastAxisRatio = axisRatio;

    if (nearEdge) {
      // Dim standard center overlay while aiming at the glowing Edge Portal
      this.el.windowDropOverlay?.classList.add('is-edge-aimed');
      this.showEdgePortal({
        edge: this.targetEdge,
        proximity: Math.max(0.45, proximity),
        axisRatio,
        armed: isArmed,
        label: isArmed
          ? `Release to beam onto ${this.getPeerName()}!`
          : `Move to ${getEdgeLabel(this.targetEdge)} edge → ${this.getPeerName()}`,
        mode: 'send',
      });

      this.sendHoverThrottled({
        active: true,
        edge: this.targetEdge,
        proximity: Math.max(0.45, proximity),
        axisRatio,
        fileName: 'Incoming file',
        fileSize: 0,
        mimeType: 'application/octet-stream',
      }, false);
    } else {
      this.el.windowDropOverlay?.classList.remove('is-edge-aimed');
      this.showEdgePortal({
        edge: this.targetEdge,
        proximity: 0.28,
        axisRatio: 0.5,
        armed: false,
        label: `Or drop on ${getEdgeLabel(this.targetEdge)} edge → ${this.getPeerName()}`,
        mode: 'send',
      });
      this.sendHoverThrottled({ active: false }, false);
    }
  }

  onWindowDragLeave() {
    if (!this.osDragActive) return;
    if (this.osDragDepth > 0) this.osDragDepth -= 1;
    if (this.osDragDepth === 0) {
      this.resetOsDragState();
    }
  }

  onWindowDrop(e) {
    if (!this.osDragActive) return;

    const wasArmed = this.osDragArmed;
    const axisRatio = this.osDragLastAxisRatio;
    const files = Array.from(e.dataTransfer?.files || []);

    if (wasArmed && files.length > 0 && this.p2p.isConnected()) {
      // Intercept drop before normal window drop handler!
      e.preventDefault();
      e.stopPropagation();

      this.el.windowDropOverlay?.classList.remove('visible', 'is-edge-aimed');
      this.osDragActive = false;
      this.osDragArmed = false;
      this.osDragDepth = 0;

      // Spawn a sleek desktop fly-off visual pill shooting off the edge
      this.animateDesktopFlyOff(files[0].name, files.length, e.clientX, e.clientY);

      this.el.edgePortal?.classList.add('is-firing');
      setTimeout(() => {
        this.el.edgePortal?.classList.remove('is-firing');
        this.hideEdgePortal();
      }, 300);

      const transferIds = files.map(() => createTransferId());
      files.forEach((file, idx) => {
        this.p2p.sendEdgeEvent({
          type: 'edge-release',
          transferId: transferIds[idx],
          edge: this.targetEdge,
          axisRatio: clamp(axisRatio + idx * 0.06, 0.14, 0.86),
          fileName: file.name,
          fileSize: file.size,
          mimeType: file.type || 'application/octet-stream',
        });
      });

      this.p2p.enqueueFiles(files, { transferIds });
      return;
    }

    this.resetOsDragState();
  }

  animateDesktopFlyOff(fileName, count, startX, startY) {
    const pill = document.createElement('div');
    pill.className = 'desktop-flyoff-pill';
    pill.textContent = count > 1 ? `${fileName} +${count - 1}` : fileName;
    pill.style.transform = `translate3d(${startX - 90}px, ${startY - 24}px, 0) scale(1)`;
    document.body.appendChild(pill);

    requestAnimationFrame(() => {
      let exitX = startX - 90;
      let exitY = startY - 24;
      if (this.targetEdge === 'right') exitX = window.innerWidth + 180;
      else if (this.targetEdge === 'left') exitX = -260;
      else if (this.targetEdge === 'top') exitY = -120;

      pill.style.transform = `translate3d(${exitX}px, ${exitY}px, 0) scale(0.8)`;
      pill.style.opacity = '0';
    });

    setTimeout(() => pill.remove(), 340);
  }

  resetOsDragState() {
    this.osDragActive = false;
    this.osDragArmed = false;
    this.osDragDepth = 0;
    this.el.windowDropOverlay?.classList.remove('is-edge-aimed');
    this.hideEdgePortal();
    if (this.p2p.isConnected()) {
      this.p2p.sendEdgeEvent({ type: 'edge-hover', active: false });
    }
  }

  /* ============================================================
     Edge Portal Visual Control
     ============================================================ */
  showEdgePortal({ edge, proximity = 0.4, axisRatio = 0.5, armed = false, label = '', mode = 'send' }) {
    const portal = this.el.edgePortal;
    if (!portal) return;

    portal.dataset.edge = edge;
    portal.dataset.mode = mode;
    portal.style.setProperty('--portal-intensity', String(clamp(proximity, 0.15, 1)));
    portal.style.setProperty('--portal-pos', `${clamp(axisRatio, 0.12, 0.88) * 100}%`);
    portal.classList.add('is-visible');
    portal.classList.toggle('is-armed', Boolean(armed));

    if (this.el.edgePortalLabel && label) {
      this.el.edgePortalLabel.textContent = label;
    }
  }

  hideEdgePortal() {
    const portal = this.el.edgePortal;
    if (!portal) return;
    portal.classList.remove('is-visible', 'is-armed');
  }

  /* ============================================================
     Incoming Cross-Screen Sync Events (From Peer via DataChannel)
     ============================================================ */
  handleRemoteEdgeEvent(msg) {
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'edge-align': {
        const mirrored = mirrorEdge(msg.edge);
        if (mirrored !== this.targetEdge) {
          this.setTargetEdge(mirrored, false);
          this.showToast(`Auto-aligned: ${this.getPeerName()} is on your ${getEdgeLabel(mirrored)} edge.`, 'info');
        }
        break;
      }

      case 'edge-hover': {
        if (!msg.active) {
          this.hideEdgePortal();
          return;
        }
        const entryEdge = mirrorEdge(msg.edge || this.targetEdge);
        const proximity = Number(msg.proximity) || 0.45;
        const axisRatio = Number.isFinite(msg.axisRatio) ? msg.axisRatio : 0.5;
        this.showEdgePortal({
          edge: entryEdge,
          proximity,
          axisRatio,
          armed: proximity >= 0.8,
          label: `Incoming from ${this.getPeerName()}…`,
          mode: 'receive',
        });
        break;
      }

      case 'edge-release': {
        this.hideEdgePortal();
        const entryEdge = mirrorEdge(msg.edge || this.targetEdge);
        this.spawnIncomingEdgeCard({
          id: msg.transferId,
          edge: entryEdge,
          axisRatio: Number.isFinite(msg.axisRatio) ? msg.axisRatio : 0.5,
          fileName: msg.fileName || 'Incoming file',
          fileSize: Number(msg.fileSize) || 0,
          mimeType: msg.mimeType || 'application/octet-stream',
        });
        break;
      }

      case 'transfer-start': {
        const card = this.incomingCards.get(msg.id);
        if (card) {
          card.el.classList.add('is-streaming');
        }
        break;
      }
    }
  }

  /* ============================================================
     Floating Edge-Receive Card (Slides In + Live Ring + Preview)
     ============================================================ */
  spawnIncomingEdgeCard({ id, edge, axisRatio, fileName, fileSize, mimeType }) {
    if (!id || !this.el.edgeIncomingLayer) return;

    // Remove existing card with same ID if any
    if (this.incomingCards.has(id)) {
      this.dismissIncomingCard(id);
    }

    const cardEl = document.createElement('div');
    cardEl.className = `edge-incoming-card from-${edge}`;
    cardEl.style.setProperty('--entry-pos', `${clamp(axisRatio, 0.18, 0.82) * 100}%`);

    const badge = getFileBadgeText(fileName, mimeType);
    cardEl.innerHTML = `
      <div class="edge-card-head">
        <div class="edge-ring-wrap">
          <svg class="edge-ring-svg" viewBox="0 0 60 60" aria-hidden="true">
            <circle class="edge-ring-bg" cx="30" cy="30" r="${RING_RADIUS}" />
            <circle class="edge-ring-fg" cx="30" cy="30" r="${RING_RADIUS}"
              stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(1)}"
              stroke-dashoffset="${RING_CIRCUMFERENCE.toFixed(1)}" />
          </svg>
          <span class="edge-ring-pct">0%</span>
        </div>
        <div class="edge-card-meta">
          <div class="edge-card-kicker">Beaming from ${escapeHtml(this.getPeerName())}</div>
          <div class="edge-card-name" title="${escapeHtml(fileName)}">${escapeHtml(fileName)}</div>
          <div class="edge-card-sub">${formatBytes(fileSize)} · <span class="edge-card-speed">${escapeHtml(badge)}</span></div>
        </div>
        <button type="button" class="edge-card-close" aria-label="Dismiss">×</button>
      </div>
      <div class="edge-card-preview hidden"></div>
      <div class="edge-card-linear">
        <div class="edge-card-linear-fill" style="width: 0%"></div>
      </div>
    `;

    cardEl.querySelector('.edge-card-close').addEventListener('click', () => {
      this.dismissIncomingCard(id);
    });

    this.el.edgeIncomingLayer.appendChild(cardEl);

    const record = {
      id,
      edge,
      el: cardEl,
      ringFg: cardEl.querySelector('.edge-ring-fg'),
      ringPct: cardEl.querySelector('.edge-ring-pct'),
      kicker: cardEl.querySelector('.edge-card-kicker'),
      speedEl: cardEl.querySelector('.edge-card-speed'),
      linearFill: cardEl.querySelector('.edge-card-linear-fill'),
      previewWrap: cardEl.querySelector('.edge-card-preview'),
      previewUrl: null,
      completed: false,
      dismissTimer: null,
    };

    this.incomingCards.set(id, record);

    // Slide smoothly into viewport on next animation frame (60fps translate3d)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        cardEl.classList.add('is-entered');
      });
    });
  }

  /**
   * Syncs live WebRTC 16 KB chunk progress directly into the floating edge card.
   */
  handleTransferUpdate(tx) {
    if (!tx || tx.direction !== 'receive') return;
    const card = this.incomingCards.get(tx.id);
    if (!card) return;

    const pct = clamp(tx.progress || 0, 0, 100);
    const offset = RING_CIRCUMFERENCE * (1 - pct / 100);

    card.ringFg.style.strokeDashoffset = offset.toFixed(1);
    card.ringPct.textContent = `${Math.round(pct)}%`;
    card.linearFill.style.width = `${pct.toFixed(1)}%`;

    if (tx.status === 'active') {
      card.speedEl.textContent = formatSpeed(tx.speed);
    } else if (tx.status === 'completed') {
      card.completed = true;
      card.el.classList.add('is-completed');
      card.ringFg.style.strokeDashoffset = '0';
      card.ringPct.textContent = '✓';
      card.kicker.textContent = 'Saved · Memory Cleared';
      card.speedEl.textContent = '100%';
      card.linearFill.style.width = '100%';

      // Auto-dismiss after brief celebration (longer if image preview is shown)
      clearTimeout(card.dismissTimer);
      const delay = card.previewUrl ? 3000 : 2200;
      card.dismissTimer = setTimeout(() => this.dismissIncomingCard(tx.id), delay);
    } else if (tx.status === 'cancelled' || tx.status === 'error') {
      this.dismissIncomingCard(tx.id);
    }
  }

  /**
   * Reveals the full received image inside the floating edge card,
   * then revokes the ObjectURL cleanly on dismiss so zero memory leaks.
   */
  handleReceivePreview({ id, fileName, previewUrl }) {
    const card = this.incomingCards.get(id);
    if (!card) {
      // Not an edge-beamed transfer — revoke preview URL immediately!
      URL.revokeObjectURL(previewUrl);
      return;
    }

    if (card.previewUrl) {
      URL.revokeObjectURL(card.previewUrl);
    }
    card.previewUrl = previewUrl;

    const img = document.createElement('img');
    img.src = previewUrl;
    img.alt = fileName || 'Received image preview';
    img.draggable = false;

    card.previewWrap.innerHTML = '';
    card.previewWrap.appendChild(img);
    card.previewWrap.classList.remove('hidden');

    clearTimeout(card.dismissTimer);
    card.dismissTimer = setTimeout(() => this.dismissIncomingCard(id), 3200);
  }

  dismissIncomingCard(id) {
    const card = this.incomingCards.get(id);
    if (!card) return;
    clearTimeout(card.dismissTimer);
    this.incomingCards.delete(id);

    card.el.classList.remove('is-entered');
    card.el.classList.add('is-exiting');

    setTimeout(() => {
      card.el.remove();
      if (card.previewUrl) {
        URL.revokeObjectURL(card.previewUrl);
        card.previewUrl = null;
      }
    }, 320);
  }

  /**
   * Full cleanup on page unload: removes listeners and revokes every ObjectURL.
   */
  destroy() {
    this.cancelActiveDrag(false);
    this.clearGallery();
    for (const id of [...this.incomingCards.keys()]) {
      this.dismissIncomingCard(id);
    }
    window.removeEventListener('dragenter', this.boundOnWindowDragEnter, true);
    window.removeEventListener('dragover', this.boundOnWindowDragOver, true);
    window.removeEventListener('dragleave', this.boundOnWindowDragLeave, true);
    window.removeEventListener('drop', this.boundOnWindowDrop, true);
  }
}
