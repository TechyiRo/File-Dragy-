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
 * where a little boy (left) and little girl (right) pull wires from
 * each device toward the center, snap the plugs together with a spark,
 * and energize both devices into a 1-to-1 DTLS link!
 */
export function playConnectionVibe({ peerName = 'Peer Device', deviceName = 'This Device' } = {}) {
  if (typeof document === 'undefined') return;

  if (typeof navigator.vibrate === 'function') {
    navigator.vibrate([15, 25, 30]);
    setTimeout(() => {
      try { navigator.vibrate([45, 20, 60]); } catch {}
    }, 1080);
  }

  // Soft pull-in tick + harmonic lock-in power-up chord right when plugs snap together (~1.1s)
  playSynthChime([392.0], 0.14, 0.03);
  setTimeout(() => {
    playSynthChime([523.25, 659.25, 783.99, 1046.5], 0.34, 0.055);
  }, 1080);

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

      <div class="connect-vibe-card connect-kids-card">
        <div class="kids-wire-scene">
          <svg class="kids-wire-svg" viewBox="0 0 340 124" fill="none" xmlns="http://www.w3.org/2000/svg">
            <!-- Subtle ground line -->
            <line x1="16" y1="106" x2="324" y2="106" stroke="rgba(18,20,24,0.14)" stroke-width="2" stroke-linecap="round" />

            <!-- Left Device (Phone) -->
            <g class="kw-device kw-device-left">
              <rect x="10" y="56" width="24" height="44" rx="5" fill="#16181d" />
              <rect x="13" y="61" width="18" height="31" rx="2.5" fill="#ebeef3" />
              <circle cx="22" cy="96" r="1.6" fill="#ebeef3" />
              <rect class="kw-screen-glow" x="13" y="61" width="18" height="31" rx="2.5" fill="#34d399" />
            </g>

            <!-- Right Device (Laptop) -->
            <g class="kw-device kw-device-right">
              <rect x="298" y="62" width="32" height="26" rx="4" fill="#16181d" />
              <rect x="301" y="65" width="26" height="20" rx="2" fill="#ebeef3" />
              <rect class="kw-screen-glow" x="301" y="65" width="26" height="20" rx="2" fill="#34d399" />
              <path d="M293 90H335L332 96H296L293 90Z" fill="#16181d" />
            </g>

            <!-- Left Wire (stretches from Phone to Center Plug) -->
            <path class="kw-wire kw-wire-left" d="M34 80 C 74 80, 96 86, 162 76" stroke="#16181d" stroke-width="4" stroke-linecap="round" />
            <path class="kw-wire-energy kw-energy-left" d="M34 80 C 74 80, 96 86, 162 76" stroke="#34d399" stroke-width="2.4" stroke-linecap="round" />

            <!-- Right Wire (stretches from Laptop to Center Plug) -->
            <path class="kw-wire kw-wire-right" d="M298 80 C 260 80, 240 86, 178 76" stroke="#16181d" stroke-width="4" stroke-linecap="round" />
            <path class="kw-wire-energy kw-energy-right" d="M298 80 C 260 80, 240 86, 178 76" stroke="#34d399" stroke-width="2.4" stroke-linecap="round" />

            <!-- Cute Little Boy (Left) pulling left plug to center -->
            <g class="kw-kid kw-boy">
              <!-- Plug held by boy -->
              <rect x="152" y="70" width="12" height="12" rx="2.5" fill="#16181d" />
              <line x1="164" y1="73.5" x2="169" y2="73.5" stroke="#16181d" stroke-width="2.2" stroke-linecap="round" />
              <line x1="164" y1="78.5" x2="169" y2="78.5" stroke="#16181d" stroke-width="2.2" stroke-linecap="round" />
              <!-- Boy body & head -->
              <g class="kw-kid-body">
                <!-- Legs (stepping animation) -->
                <path class="kw-leg kw-leg-a" d="M132 88 L125 104" stroke="#16181d" stroke-width="3.4" stroke-linecap="round" />
                <path class="kw-leg kw-leg-b" d="M137 88 L143 104" stroke="#16181d" stroke-width="3.4" stroke-linecap="round" />
                <!-- Hoodie torso -->
                <rect x="126" y="65" width="17" height="24" rx="7" fill="#16181d" />
                <!-- Arms reaching forward to hold plug -->
                <path d="M140 72 L153 75" stroke="#16181d" stroke-width="3.2" stroke-linecap="round" />
                <path d="M138 77 L153 78" stroke="#2c313d" stroke-width="2.8" stroke-linecap="round" />
                <!-- Head + cute cap/hair -->
                <circle cx="134" cy="52" r="10.5" fill="#ffffff" stroke="#16181d" stroke-width="2.6" />
                <path d="M124 49 C125 40, 142 39, 145 48 L148 49" fill="#16181d" />
                <circle cx="138" cy="52" r="1.4" fill="#16181d" />
                <path d="M136 56.5 Q138.5 58.5 141 56.5" stroke="#16181d" stroke-width="1.5" stroke-linecap="round" fill="none" />
              </g>
            </g>

            <!-- Cute Little Girl (Right) pulling right plug to center -->
            <g class="kw-kid kw-girl">
              <!-- Socket plug held by girl -->
              <rect x="175" y="70" width="12" height="12" rx="2.5" fill="#16181d" />
              <rect x="171" y="72.5" width="5" height="7" rx="1.2" fill="#34d399" />
              <!-- Girl body & head -->
              <g class="kw-kid-body">
                <!-- Legs (stepping animation) -->
                <path class="kw-leg kw-leg-a" d="M204 89 L198 104" stroke="#16181d" stroke-width="3.2" stroke-linecap="round" />
                <path class="kw-leg kw-leg-b" d="M209 89 L215 104" stroke="#16181d" stroke-width="3.2" stroke-linecap="round" />
                <!-- Cute A-line dress -->
                <path d="M201 66 H212 L218 90 H195 L201 66 Z" fill="#16181d" stroke="#16181d" stroke-width="1.5" stroke-linejoin="round" />
                <!-- Arms reaching forward to hold socket -->
                <path d="M201 72 L187 75" stroke="#16181d" stroke-width="3.2" stroke-linecap="round" />
                <path d="M203 77 L187 78" stroke="#2c313d" stroke-width="2.8" stroke-linecap="round" />
                <!-- Twin pigtails + hair + head -->
                <circle cx="218" cy="48" r="5" fill="#16181d" />
                <circle cx="195" cy="48" r="4.2" fill="#16181d" />
                <circle cx="206.5" cy="52" r="10.5" fill="#ffffff" stroke="#16181d" stroke-width="2.6" />
                <path d="M196 50 C197 40, 216 40, 217 50 C212 46, 201 46, 196 50 Z" fill="#16181d" />
                <!-- Hair bow -->
                <circle cx="215" cy="44" r="2.2" fill="#34d399" />
                <!-- Cute eye & smile -->
                <circle cx="202.5" cy="52" r="1.4" fill="#16181d" />
                <path d="M200 56.5 Q202.5 58.5 205 56.5" stroke="#16181d" stroke-width="1.5" stroke-linecap="round" fill="none" />
              </g>
            </g>

            <!-- Center Connection Spark Burst (triggers right when wires snap together!) -->
            <g class="kw-spark-burst" transform="translate(170, 76)">
              <circle class="kw-spark-ring" cx="0" cy="0" r="10" stroke="#34d399" stroke-width="2.6" fill="none" />
              <circle class="kw-spark-core" cx="0" cy="0" r="5" fill="#34d399" />
              <line class="kw-ray" x1="0" y1="-12" x2="0" y2="-22" stroke="#16181d" stroke-width="2.4" stroke-linecap="round" />
              <line class="kw-ray" x1="0" y1="12" x2="0" y2="22" stroke="#16181d" stroke-width="2.4" stroke-linecap="round" />
              <line class="kw-ray" x1="-10" y1="-10" x2="-18" y2="-18" stroke="#34d399" stroke-width="2.4" stroke-linecap="round" />
              <line class="kw-ray" x1="10" y1="-10" x2="18" y2="-18" stroke="#34d399" stroke-width="2.4" stroke-linecap="round" />
              <line class="kw-ray" x1="-10" y1="10" x2="-18" y2="18" stroke="#34d399" stroke-width="2.4" stroke-linecap="round" />
              <line class="kw-ray" x1="10" y1="10" x2="18" y2="18" stroke="#34d399" stroke-width="2.4" stroke-linecap="round" />
            </g>
          </svg>
        </div>

        <div class="connect-vibe-pill connect-vibe-pill-delayed">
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
  }, reduced ? 1300 : 2750);
}

/**
 * Plays the reverse animated Disconnect Vibe where the little boy and
 * little girl unplug the cables in the center and pull their wires back
 * to their own devices (Phone <- Boy | Girl -> Laptop).
 */
export function playDisconnectVibe({ peerName = 'Peer Device', deviceName = 'This Device' } = {}) {
  if (typeof document === 'undefined') return;

  if (typeof navigator.vibrate === 'function') {
    navigator.vibrate([25, 30, 18]);
  }
  playSynthChime([523.25, 349.23], 0.24, 0.045);

  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const existing = document.querySelector('.connect-vibe-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.className = `connect-vibe-overlay is-disconnecting${reduced ? ' is-reduced' : ''}`;
  overlay.setAttribute('aria-hidden', 'true');

  overlay.innerHTML = `
    <div class="connect-vibe-stage">
      <div class="connect-vibe-card connect-kids-card">
        <div class="kids-wire-scene">
          <svg class="kids-wire-svg" viewBox="0 0 340 124" fill="none" xmlns="http://www.w3.org/2000/svg">
            <line x1="16" y1="106" x2="324" y2="106" stroke="rgba(18,20,24,0.14)" stroke-width="2" stroke-linecap="round" />

            <!-- Left Device (Phone) -->
            <g class="kw-device kw-device-left">
              <rect x="10" y="56" width="24" height="44" rx="5" fill="#16181d" />
              <rect x="13" y="61" width="18" height="31" rx="2.5" fill="#ebeef3" />
              <circle cx="22" cy="96" r="1.6" fill="#ebeef3" />
              <rect class="kw-screen-off" x="13" y="61" width="18" height="31" rx="2.5" fill="#34d399" />
            </g>

            <!-- Right Device (Laptop) -->
            <g class="kw-device kw-device-right">
              <rect x="298" y="62" width="32" height="26" rx="4" fill="#16181d" />
              <rect x="301" y="65" width="26" height="20" rx="2" fill="#ebeef3" />
              <rect class="kw-screen-off" x="301" y="65" width="26" height="20" rx="2" fill="#34d399" />
              <path d="M293 90H335L332 96H296L293 90Z" fill="#16181d" />
            </g>

            <!-- Wires retracting back toward each device -->
            <path class="kw-wire-retract" d="M34 80 C 74 80, 96 86, 162 76" stroke="#16181d" stroke-width="4" stroke-linecap="round" />
            <path class="kw-wire-retract" d="M298 80 C 260 80, 240 86, 178 76" stroke="#16181d" stroke-width="4" stroke-linecap="round" />

            <!-- Little Boy pulling left plug back to Phone -->
            <g class="kw-kid kw-boy-return">
              <rect x="152" y="70" width="12" height="12" rx="2.5" fill="#16181d" />
              <line x1="164" y1="73.5" x2="169" y2="73.5" stroke="#16181d" stroke-width="2.2" stroke-linecap="round" />
              <line x1="164" y1="78.5" x2="169" y2="78.5" stroke="#16181d" stroke-width="2.2" stroke-linecap="round" />
              <g class="kw-kid-body">
                <path class="kw-leg kw-leg-a" d="M132 88 L125 104" stroke="#16181d" stroke-width="3.4" stroke-linecap="round" />
                <path class="kw-leg kw-leg-b" d="M137 88 L143 104" stroke="#16181d" stroke-width="3.4" stroke-linecap="round" />
                <rect x="126" y="65" width="17" height="24" rx="7" fill="#16181d" />
                <path d="M140 72 L153 75" stroke="#16181d" stroke-width="3.2" stroke-linecap="round" />
                <path d="M138 77 L153 78" stroke="#2c313d" stroke-width="2.8" stroke-linecap="round" />
                <circle cx="134" cy="52" r="10.5" fill="#ffffff" stroke="#16181d" stroke-width="2.6" />
                <path d="M124 49 C125 40, 142 39, 145 48 L148 49" fill="#16181d" />
                <circle cx="138" cy="52" r="1.4" fill="#16181d" />
                <path d="M136 57.5 Q138.5 56 141 57.5" stroke="#16181d" stroke-width="1.5" stroke-linecap="round" fill="none" />
              </g>
            </g>

            <!-- Little Girl pulling right socket back to Laptop -->
            <g class="kw-kid kw-girl-return">
              <rect x="175" y="70" width="12" height="12" rx="2.5" fill="#16181d" />
              <rect x="171" y="72.5" width="5" height="7" rx="1.2" fill="#f43f5e" />
              <g class="kw-kid-body">
                <path class="kw-leg kw-leg-a" d="M204 89 L198 104" stroke="#16181d" stroke-width="3.2" stroke-linecap="round" />
                <path class="kw-leg kw-leg-b" d="M209 89 L215 104" stroke="#16181d" stroke-width="3.2" stroke-linecap="round" />
                <path d="M201 66 H212 L218 90 H195 L201 66 Z" fill="#16181d" stroke="#16181d" stroke-width="1.5" stroke-linejoin="round" />
                <path d="M201 72 L187 75" stroke="#16181d" stroke-width="3.2" stroke-linecap="round" />
                <path d="M203 77 L187 78" stroke="#2c313d" stroke-width="2.8" stroke-linecap="round" />
                <circle cx="218" cy="48" r="5" fill="#16181d" />
                <circle cx="195" cy="48" r="4.2" fill="#16181d" />
                <circle cx="206.5" cy="52" r="10.5" fill="#ffffff" stroke="#16181d" stroke-width="2.6" />
                <path d="M196 50 C197 40, 216 40, 217 50 C212 46, 201 46, 196 50 Z" fill="#16181d" />
                <circle cx="215" cy="44" r="2.2" fill="#f43f5e" />
                <circle cx="202.5" cy="52" r="1.4" fill="#16181d" />
                <path d="M200 57.5 Q202.5 56 205 57.5" stroke="#16181d" stroke-width="1.5" stroke-linecap="round" fill="none" />
              </g>
            </g>

            <!-- Unplug pop burst in center -->
            <g class="kw-unplug-burst" transform="translate(170, 76)">
              <circle cx="0" cy="0" r="8" stroke="#f43f5e" stroke-width="2.4" fill="none" />
              <line x1="-10" y1="-10" x2="-16" y2="-16" stroke="#f43f5e" stroke-width="2.2" stroke-linecap="round" />
              <line x1="10" y1="-10" x2="16" y2="-16" stroke="#f43f5e" stroke-width="2.2" stroke-linecap="round" />
              <line x1="-10" y1="10" x2="-16" y2="16" stroke="#16181d" stroke-width="2.2" stroke-linecap="round" />
              <line x1="10" y1="10" x2="16" y2="16" stroke="#16181d" stroke-width="2.2" stroke-linecap="round" />
            </g>
          </svg>
        </div>

        <div class="connect-vibe-pill connect-vibe-pill-unplug">
          <i class="disconnect-dot"></i>
          <span>DISCONNECTED · READY</span>
        </div>
        <div class="connect-vibe-names">${escapeText(deviceName)} ✕ ${escapeText(peerName)}</div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  setTimeout(() => {
    overlay.classList.add('is-fading');
    setTimeout(() => overlay.remove(), 380);
  }, reduced ? 1000 : 1900);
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
