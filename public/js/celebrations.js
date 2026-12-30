/**
 * FileDragy 60fps Connection Vibe & File-Type-Aware Transfer Celebration Engine
 * - Device Connection Vibe: Phone <-> Laptop energy lock-in beam + shockwaves + harmonic chime
 * - Image Sprinkler: Photo polaroids + shimmering sparkles sprinkling across the viewport
 * - File Flow Open: 3D unfolding document pages fanning open smoothly
 * - Video / Audio / Archive custom celebration flows
 * - 100% GPU-accelerated (transform: translate3d / rotateY / opacity), zero external assets
 */

let sharedAudioCtx = null;

function playSynthChime(notes = [523.25, 783.99], duration = 0.22, gainPeak = 0.055) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    const now = sharedAudioCtx.currentTime;
    notes.forEach((freq, idx) => {
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.085);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.085);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + idx * 0.085 + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + duration);
      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);
      osc.start(now + idx * 0.085);
      osc.stop(now + idx * 0.085 + duration + 0.04);
    });
  } catch {
    // Ignore autoplay-blocked audio
  }
}

export function classifyFileCategory(fileName = '', mimeType = '') {
  const mime = String(mimeType || '').toLowerCase();
  const ext = String(fileName || '').split('.').pop()?.toLowerCase() || '';

  if (mime.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'svg', 'heic', 'avif'].includes(ext)) {
    return 'image';
  }
  if (mime.startsWith('video/') || ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'].includes(ext)) {
    return 'video';
  }
  if (mime.startsWith('audio/') || ['mp3', 'wav', 'flac', 'm4a', 'ogg', 'aac'].includes(ext)) {
    return 'audio';
  }
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'apk'].includes(ext)) {
    return 'archive';
  }
  return 'file';
}

function escapeText(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Plays a full-viewport non-blocking animated Device Connection Vibe
 * when two devices complete their 1-to-1 WebRTC DTLS handshake.
 */
export function playConnectionVibe({ peerName = 'Peer Device', deviceName = 'This Device' } = {}) {
  if (typeof document === 'undefined') return;

  if (typeof navigator.vibrate === 'function') {
    navigator.vibrate([18, 30, 48]);
  }
  playSynthChime([440, 554.37, 659.25], 0.28, 0.05);

  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const existing = document.querySelector('.connect-vibe-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.className = `connect-vibe-overlay${reduced ? ' is-reduced' : ''}`;
  overlay.setAttribute('aria-hidden', 'true');

  overlay.innerHTML = `
    <div class="connect-vibe-stage">
      <span class="connect-wave w1"></span>
      <span class="connect-wave w2"></span>
      <span class="connect-wave w3"></span>
      <div class="connect-vibe-card">
        <div class="connect-devices-row">
          <div class="connect-node node-left">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="6" y="2" width="12" height="20" rx="2.5"></rect>
              <line x1="12" y1="18" x2="12.01" y2="18"></line>
            </svg>
          </div>
          <div class="connect-beam-track">
            <span class="connect-beam-fill"></span>
            <span class="connect-beam-spark"></span>
          </div>
          <div class="connect-node node-right">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="2" y="3" width="20" height="14" rx="2.5"></rect>
              <line x1="8" y1="21" x2="16" y2="21"></line>
              <line x1="12" y1="17" x2="12" y2="21"></line>
            </svg>
          </div>
        </div>
        <div class="connect-vibe-pill">
          <i class="connect-live-dot"></i>
          <span>1-to-1 LINKED · DTLS</span>
        </div>
        <div class="connect-vibe-names">${escapeText(deviceName)} ↔ ${escapeText(peerName)}</div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  setTimeout(() => {
    overlay.classList.add('is-fading');
    setTimeout(() => overlay.remove(), 420);
  }, reduced ? 1200 : 1950);
}

/**
 * Plays a file-type-aware celebration animation when a file finishes sending or receiving:
 * - Image -> Image Sprinkler (fluttering photo frames + sparkles + optional thumbnail preview)
 * - File / Doc -> File Flow Open (3D unfolding pages flowing open)
 * - Video -> Cinema Frame Flow
 * - Audio -> Acoustic Equalizer Pulse
 * - Archive / APK -> Vault Packet Fan
 */
export function playTransferCelebration({
  fileName = 'File',
  mimeType = '',
  direction = 'receive',
  previewUrl = '',
} = {}) {
  if (typeof document === 'undefined') return;

  const category = classifyFileCategory(fileName, mimeType);
  if (typeof navigator.vibrate === 'function') {
    navigator.vibrate([14, 22, 34]);
  }
  playSynthChime([523.25, 659.25, 783.99], 0.22, 0.045);

  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const layer = document.createElement('div');
  layer.className = `celebrate-overlay celebrate-${category}${reduced ? ' is-reduced' : ''}`;
  layer.setAttribute('aria-hidden', 'true');

  const shortName = fileName.length > 26 ? `${fileName.slice(0, 23)}…` : fileName;
  const actionLabel = direction === 'send' ? 'Sent' : 'Saved';

  if (category === 'image') {
    // IMAGE SPRINKLER: shimmering polaroid mini-frames + sparkles sprinkling outward
    let particlesHtml = '';
    if (!reduced) {
      for (let i = 0; i < 16; i++) {
        const angle = (i / 16) * Math.PI * 2 + (Math.random() - 0.5) * 0.28;
        const dist = 110 + Math.random() * 145;
        const dx = (Math.cos(angle) * dist).toFixed(1);
        const dy = (Math.sin(angle) * dist - 24).toFixed(1);
        const rot = Math.round((Math.random() - 0.5) * 90);
        const delay = i * 26;
        const isPolaroid = i % 2 === 0;
        particlesHtml += isPolaroid
          ? `<span class="img-sprinkle-card" style="--dx:${dx}px;--dy:${dy}px;--rot:${rot}deg;--delay:${delay}ms"><i></i></span>`
          : `<span class="img-sprinkle-spark" style="--dx:${dx}px;--dy:${dy}px;--delay:${delay}ms"></span>`;
      }
    }

    const thumbHtml = previewUrl
      ? `<div class="celebrate-photo-preview"><img src="${escapeText(previewUrl)}" alt="" /></div>`
      : `<div class="celebrate-photo-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg></div>`;

    layer.innerHTML = `
      <div class="celebrate-center">
        <div class="sprinkler-field">${particlesHtml}</div>
        <div class="celebrate-hero-card">
          ${thumbHtml}
          <div class="celebrate-badge">Image ${actionLabel}</div>
          <div class="celebrate-name">${escapeText(shortName)}</div>
        </div>
      </div>
    `;
  } else if (category === 'video') {
    let stripsHtml = '';
    if (!reduced) {
      for (let i = 0; i < 6; i++) {
        stripsHtml += `<span class="video-flow-frame" style="--idx:${i}"></span>`;
      }
    }
    layer.innerHTML = `
      <div class="celebrate-center">
        <div class="video-flow-strip">${stripsHtml}</div>
        <div class="celebrate-hero-card">
          <div class="celebrate-play-ring">
            <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="8 5 19 12 8 19 8 5"/></svg>
          </div>
          <div class="celebrate-badge">Video ${actionLabel}</div>
          <div class="celebrate-name">${escapeText(shortName)}</div>
        </div>
      </div>
    `;
  } else if (category === 'audio') {
    layer.innerHTML = `
      <div class="celebrate-center">
        <div class="celebrate-hero-card">
          <div class="audio-eq-burst">
            <i></i><i></i><i></i><i></i><i></i>
          </div>
          <div class="celebrate-badge">Audio ${actionLabel}</div>
          <div class="celebrate-name">${escapeText(shortName)}</div>
        </div>
      </div>
    `;
  } else {
    // FILE FLOW OPEN (Documents, PDFs, Archives, APKs, General Files):
    // 3D sculpted document that smoothly unfolds & fans its pages open!
    layer.innerHTML = `
      <div class="celebrate-center">
        <div class="celebrate-hero-card celebrate-file-card">
          <div class="file-flow-book">
            <span class="file-sheet sheet-back"></span>
            <span class="file-sheet sheet-mid"></span>
            <span class="file-sheet sheet-front">
              <i class="sheet-line l1"></i>
              <i class="sheet-line l2"></i>
              <i class="sheet-line l3"></i>
            </span>
            <span class="file-sheet sheet-fly-1"></span>
            <span class="file-sheet sheet-fly-2"></span>
          </div>
          <div class="celebrate-badge">${category === 'archive' ? 'Package' : 'File'} ${actionLabel}</div>
          <div class="celebrate-name">${escapeText(shortName)}</div>
        </div>
      </div>
    `;
  }

  document.body.appendChild(layer);
  setTimeout(() => {
    layer.classList.add('is-fading');
    setTimeout(() => layer.remove(), 380);
  }, reduced ? 1100 : 1750);
}
