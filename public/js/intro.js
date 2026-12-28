/**
 * FileDragy Cinematic 60fps Splash Intro
 * Recreates the Phone <-> Laptop energy-beam transfer, dual cyan/violet vortex,
 * and hexagonal FD logo crystallization before smoothly revealing the landing page.
 *
 * - Pure HTML5 Canvas + Vector SVG (zero external assets, instant load on LAN/mobile)
 * - Adapts cleanly to every portrait phone & landscape desktop aspect ratio
 * - Runs non-blocking while WebRTC/signaling connects in the background
 * - Respects prefers-reduced-motion and supports instant Skip
 */

const TOTAL_DURATION_MS = 5200;

function clamp(v, min, max) {
  return Math.min(Math.max(v, min), max);
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - clamp(t, 0, 1), 3);
}

function easeInOutCubic(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function quadBezier(p0, p1, p2, t) {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawFileGlyph(ctx, x, y, size, colorTop, colorBottom, alpha = 1, scale = 1) {
  if (alpha <= 0.01 || scale <= 0.01) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.globalAlpha = clamp(alpha, 0, 1);

  const w = size * 0.78;
  const h = size;
  const fold = size * 0.28;
  const hw = w / 2;
  const hh = h / 2;

  ctx.shadowColor = colorTop;
  ctx.shadowBlur = 22;

  const grad = ctx.createLinearGradient(-hw, -hh, hw, hh);
  grad.addColorStop(0, colorTop);
  grad.addColorStop(1, colorBottom);

  ctx.beginPath();
  ctx.moveTo(-hw + 4, -hh);
  ctx.lineTo(hw - fold, -hh);
  ctx.lineTo(hw, -hh + fold);
  ctx.lineTo(hw, hh - 4);
  ctx.quadraticCurveTo(hw, hh, hw - 4, hh);
  ctx.lineTo(-hw + 4, hh);
  ctx.quadraticCurveTo(-hw, hh, -hw, hh - 4);
  ctx.lineTo(-hw, -hh + 4);
  ctx.quadraticCurveTo(-hw, -hh, -hw + 4, -hh);
  ctx.closePath();

  ctx.fillStyle = grad;
  ctx.fill();

  // Folded corner highlight
  ctx.shadowBlur = 0;
  ctx.beginPath();
  ctx.moveTo(hw - fold, -hh);
  ctx.lineTo(hw - fold, -hh + fold);
  ctx.lineTo(hw, -hh + fold);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
  ctx.fill();

  ctx.restore();
}

function drawPhone(ctx, cx, cy, scale, screenGlowColor, screenGlowAlpha, fadeAlpha) {
  if (fadeAlpha <= 0.01) return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.rotate(-0.1);
  ctx.globalAlpha = clamp(fadeAlpha, 0, 1);

  const w = 52;
  const h = 96;

  // Chassis
  drawRoundedRect(ctx, -w / 2, -h / 2, w, h, 10);
  const frameGrad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  frameGrad.addColorStop(0, '#5a6678');
  frameGrad.addColorStop(0.45, '#1d2430');
  frameGrad.addColorStop(1, '#3b4658');
  ctx.fillStyle = frameGrad;
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.stroke();

  // Screen
  drawRoundedRect(ctx, -w / 2 + 3.5, -h / 2 + 3.5, w - 7, h - 7, 7);
  ctx.fillStyle = '#0c111a';
  ctx.fill();

  if (screenGlowAlpha > 0.01) {
    const sGrad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
    sGrad.addColorStop(0, screenGlowColor);
    sGrad.addColorStop(1, 'rgba(34, 211, 238, 0.25)');
    ctx.save();
    ctx.globalAlpha = clamp(fadeAlpha * screenGlowAlpha, 0, 1);
    ctx.shadowColor = screenGlowColor;
    ctx.shadowBlur = 18;
    ctx.fillStyle = sGrad;
    ctx.fill();
    ctx.restore();
  }

  // Notch
  drawRoundedRect(ctx, -9, -h / 2 + 5.5, 18, 4, 2);
  ctx.fillStyle = '#151c28';
  ctx.fill();

  ctx.restore();
}

function drawLaptop(ctx, cx, cy, scale, screenGlowAlpha, rimGlowAlpha, fadeAlpha) {
  if (fadeAlpha <= 0.01) return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.globalAlpha = clamp(fadeAlpha, 0, 1);

  const sw = 136;
  const sh = 86;
  const sx = -sw / 2;
  const sy = -sh + 14;

  // Lid outer rim
  drawRoundedRect(ctx, sx - 2, sy - 2, sw + 4, sh + 4, 8);
  ctx.fillStyle = '#252e3d';
  ctx.fill();

  if (rimGlowAlpha > 0.01) {
    ctx.save();
    ctx.strokeStyle = `rgba(34, 211, 238, ${clamp(rimGlowAlpha, 0, 0.95)})`;
    ctx.lineWidth = 1.8;
    ctx.shadowColor = '#22d3ee';
    ctx.shadowBlur = 16;
    ctx.stroke();
    ctx.restore();
  } else {
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Display interior
  drawRoundedRect(ctx, sx + 3, sy + 3, sw - 6, sh - 6, 5);
  ctx.fillStyle = '#090d14';
  ctx.fill();

  if (screenGlowAlpha > 0.01) {
    ctx.save();
    ctx.clip();
    const sGrad = ctx.createLinearGradient(sx, sy, sx + sw, sy + sh);
    sGrad.addColorStop(0, `rgba(34, 211, 238, ${0.85 * screenGlowAlpha})`);
    sGrad.addColorStop(0.6, `rgba(14, 165, 233, ${0.65 * screenGlowAlpha})`);
    sGrad.addColorStop(1, `rgba(99, 102, 241, ${0.55 * screenGlowAlpha})`);
    ctx.fillStyle = sGrad;
    ctx.fillRect(sx, sy, sw, sh);

    // Subtle energy wave inside laptop screen
    ctx.beginPath();
    ctx.moveTo(sx, sy + sh * 0.62);
    ctx.bezierCurveTo(
      sx + sw * 0.3, sy + sh * 0.32,
      sx + sw * 0.7, sy + sh * 0.82,
      sx + sw, sy + sh * 0.45
    );
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.55 * screenGlowAlpha})`;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  // Laptop base deck
  ctx.beginPath();
  ctx.moveTo(sx - 18, sy + sh + 4);
  ctx.lineTo(sx + sw + 18, sy + sh + 4);
  ctx.lineTo(sx + sw + 10, sy + sh + 11);
  ctx.lineTo(sx - 10, sy + sh + 11);
  ctx.closePath();
  const baseGrad = ctx.createLinearGradient(sx - 18, sy + sh + 4, sx + sw + 18, sy + sh + 11);
  baseGrad.addColorStop(0, '#475569');
  baseGrad.addColorStop(0.5, '#1e2633');
  baseGrad.addColorStop(1, '#475569');
  ctx.fillStyle = baseGrad;
  ctx.fill();

  ctx.restore();
}

function drawEnergyRibbon(ctx, p0, p1, p2, progress, colorStart, colorEnd, widthScale = 1) {
  if (progress <= 0.02) return;
  const tail = Math.max(0, progress - 0.58);
  const steps = 26;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.shadowColor = colorStart;
  ctx.shadowBlur = 18;

  for (let i = 0; i < steps; i++) {
    const t0 = tail + (progress - tail) * (i / steps);
    const t1 = tail + (progress - tail) * ((i + 1) / steps);
    const a = quadBezier(p0, p1, p2, t0);
    const b = quadBezier(p0, p1, p2, t1);
    const frac = i / steps;

    // Gentle sinusoidal ribbon twist
    const wave = Math.sin(frac * Math.PI * 2.5 - progress * 8) * 6 * widthScale * Math.sin(frac * Math.PI);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y + wave);
    ctx.lineTo(b.x, b.y + wave);
    ctx.strokeStyle = i % 2 === 0 ? colorStart : colorEnd;
    ctx.globalAlpha = frac * 0.85;
    ctx.lineWidth = (2 + frac * 11) * widthScale;
    ctx.stroke();
  }
  ctx.restore();
}

export function playIntroSplash() {
  const overlay = document.getElementById('introSplash');
  const canvas = document.getElementById('introCanvas');
  const logoLockup = document.getElementById('introLogoLockup');
  const skipBtn = document.getElementById('skipIntroBtn');
  const appShell = document.querySelector('.app-shell');

  if (!overlay || !canvas || !logoLockup) return;

  // Respect accessibility reduced-motion preference immediately
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    overlay.classList.add('is-hidden');
    appShell?.classList.add('is-revealed');
    return;
  }

  let finished = false;
  let rafId = null;
  const ctx = canvas.getContext('2d');
  const particles = [];

  // Reset state cleanly (supports Replay too!)
  overlay.classList.remove('is-hidden', 'is-exiting');
  logoLockup.classList.remove('is-visible');

  let width = window.innerWidth;
  let height = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();

  function spawnParticles(x, y, count, color, speed = 2.6, spread = Math.PI * 2) {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * spread;
      const spd = (0.4 + Math.random() * 0.9) * speed;
      particles.push({
        x: x + (Math.random() - 0.5) * 14,
        y: y + (Math.random() - 0.5) * 14,
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd - 0.4,
        r: 1.2 + Math.random() * 2.4,
        alpha: 0.75 + Math.random() * 0.25,
        decay: 0.012 + Math.random() * 0.016,
        color,
      });
    }
  }

  let laptopBurstDone = false;
  let phoneBurstDone = false;
  let vortexBurstDone = false;
  let logoShown = false;

  const startTime = performance.now();

  function finishSplash() {
    if (finished) return;
    finished = true;
    if (rafId) cancelAnimationFrame(rafId);
    window.removeEventListener('resize', resize);
    skipBtn?.removeEventListener('click', finishSplash);

    overlay.classList.add('is-exiting');
    appShell?.classList.add('is-revealed');

    setTimeout(() => {
      overlay.classList.add('is-hidden');
      overlay.classList.remove('is-exiting');
      ctx.clearRect(0, 0, width, height);
    }, 520);
  }

  skipBtn?.addEventListener('click', finishSplash);
  window.addEventListener('resize', resize);

  function frame(now) {
    if (finished) return;
    const elapsed = now - startTime;

    ctx.clearRect(0, 0, width, height);

    const cx = width / 2;
    const cy = height / 2;
    const compact = width < 600;
    const sceneScale = compact ? clamp(width / 390, 0.72, 0.95) : clamp(width / 1100, 0.95, 1.28);

    const spreadX = compact ? width * 0.27 : Math.min(width * 0.21, 215);
    const baseY = cy + (compact ? 18 : 26);
    const phonePos = { x: cx - spreadX, y: baseY - 12 * sceneScale };
    const laptopPos = { x: cx + spreadX * 0.95, y: baseY + 6 * sceneScale };

    // Subtle circuit floor line (0.0s -> 3.0s)
    const floorAlpha = elapsed < 2600 ? Math.min(1, elapsed / 400) : clamp(1 - (elapsed - 2600) / 500, 0, 1);
    if (floorAlpha > 0.01) {
      ctx.save();
      const lineY = baseY + 34 * sceneScale;
      const lineGrad = ctx.createLinearGradient(cx - spreadX * 1.9, lineY, cx + spreadX * 1.9, lineY);
      lineGrad.addColorStop(0, 'transparent');
      lineGrad.addColorStop(0.25, `rgba(34, 211, 238, ${0.35 * floorAlpha})`);
      lineGrad.addColorStop(0.5, `rgba(129, 140, 248, ${0.42 * floorAlpha})`);
      lineGrad.addColorStop(0.75, `rgba(34, 211, 238, ${0.35 * floorAlpha})`);
      lineGrad.addColorStop(1, 'transparent');
      ctx.strokeStyle = lineGrad;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cx - spreadX * 1.9, lineY);
      ctx.lineTo(cx - spreadX * 0.3, lineY);
      ctx.lineTo(cx - spreadX * 0.15, lineY + 6);
      ctx.lineTo(cx + spreadX * 0.2, lineY + 6);
      ctx.lineTo(cx + spreadX * 0.35, lineY);
      ctx.lineTo(cx + spreadX * 1.9, lineY);
      ctx.stroke();
      ctx.restore();
    }

    // Device presence & swirl-out timing
    const deviceFadeIn = easeOutCubic(elapsed / 380);
    const deviceFadeOut = elapsed < 2650 ? 1 : clamp(1 - (elapsed - 2650) / 450, 0, 1);
    const deviceAlpha = deviceFadeIn * deviceFadeOut;

    // Laptop screen glow lights up after cyan arrival (~1.25s)
    const laptopGlow = elapsed < 1200 ? 0 : easeOutCubic((elapsed - 1200) / 360) * deviceFadeOut;
    const laptopRim = elapsed < 600 ? 0 : easeOutCubic((elapsed - 600) / 500) * deviceFadeOut;

    // Phone screen glow lights up on violet return (~2.4s)
    const phoneGlow = elapsed < 2350 ? 0.15 * deviceAlpha : easeOutCubic((elapsed - 2350) / 260) * deviceFadeOut;
    const phoneGlowColor = elapsed < 2200 ? 'rgba(34, 211, 238, 0.7)' : 'rgba(168, 85, 247, 0.9)';

    // Slightly pull devices toward center as vortex starts (2.65s -> 3.1s)
    const pull = elapsed < 2650 ? 0 : easeInOutCubic((elapsed - 2650) / 480);
    const pX = phonePos.x + (cx - phonePos.x) * pull * 0.75;
    const pY = phonePos.y + (cy - phonePos.y) * pull * 0.5;
    const lX = laptopPos.x + (cx - laptopPos.x) * pull * 0.75;
    const lY = laptopPos.y + (cy - laptopPos.y) * pull * 0.5;

    drawPhone(ctx, pX, pY, sceneScale * (1 - pull * 0.35), phoneGlowColor, phoneGlow, deviceAlpha);
    drawLaptop(ctx, lX, lY, sceneScale * (1 - pull * 0.35), laptopGlow, laptopRim, deviceAlpha);

    // STAGE 1 (0.18s -> 1.32s): Cyan File Phone -> Laptop
    if (elapsed >= 180 && elapsed <= 1450) {
      const t = easeInOutCubic((elapsed - 180) / 1120);
      const start = { x: phonePos.x, y: phonePos.y - 12 * sceneScale };
      const ctrl = { x: cx - 10, y: baseY - 145 * sceneScale };
      const end = { x: laptopPos.x, y: laptopPos.y - 24 * sceneScale };
      const pos = quadBezier(start, ctrl, end, t);

      drawEnergyRibbon(ctx, start, ctrl, end, t, '#22d3ee', '#38bdf8', sceneScale);
      if (t < 0.96) {
        drawFileGlyph(ctx, pos.x, pos.y, 44 * sceneScale, '#67e8f9', '#06b6d4', 1 - Math.max(0, (t - 0.85) * 6), 0.75 + Math.sin(t * Math.PI) * 0.35);
      }

      if (Math.random() < 0.55) {
        spawnParticles(pos.x, pos.y, 1, '#38bdf8', 1.5);
      }

      if (t >= 0.95 && !laptopBurstDone) {
        laptopBurstDone = true;
        spawnParticles(end.x, end.y + 12 * sceneScale, 34, '#22d3ee', 4.2);
      }
    }

    // Cyan ripple ring under laptop (1.22s -> 1.95s)
    if (elapsed >= 1220 && elapsed <= 1980) {
      const rt = easeOutCubic((elapsed - 1220) / 740);
      ctx.save();
      ctx.strokeStyle = `rgba(34, 211, 238, ${(1 - rt) * 0.8})`;
      ctx.lineWidth = 2.4 * (1 - rt * 0.5);
      ctx.shadowColor = '#22d3ee';
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.ellipse(laptopPos.x, laptopPos.y + 16 * sceneScale, (24 + rt * 115) * sceneScale, (8 + rt * 28) * sceneScale, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // STAGE 2 (1.55s -> 2.55s): Violet File Laptop -> Phone
    if (elapsed >= 1550 && elapsed <= 2650) {
      const t = easeInOutCubic((elapsed - 1550) / 960);
      const start = { x: laptopPos.x, y: laptopPos.y - 26 * sceneScale };
      const ctrl = { x: cx + 10, y: baseY - 152 * sceneScale };
      const end = { x: phonePos.x, y: phonePos.y - 6 * sceneScale };
      const pos = quadBezier(start, ctrl, end, t);

      drawEnergyRibbon(ctx, start, ctrl, end, t, '#c084fc', '#818cf8', sceneScale);
      if (t < 0.96) {
        drawFileGlyph(ctx, pos.x, pos.y, 44 * sceneScale, '#c084fc', '#6366f1', 1 - Math.max(0, (t - 0.85) * 6), 0.75 + Math.sin(t * Math.PI) * 0.35);
      }

      if (Math.random() < 0.55) {
        spawnParticles(pos.x, pos.y, 1, '#c084fc', 1.6);
      }

      if (t >= 0.94 && !phoneBurstDone) {
        phoneBurstDone = true;
        spawnParticles(end.x, end.y, 38, '#c084fc', 4.6);
        spawnParticles(end.x, end.y, 18, '#e0f2fe', 3.4);
      }
    }

    // STAGE 3 (2.65s -> 3.65s): Twin Cyan + Violet Spiral Vortex Crystallizing Logo
    if (elapsed >= 2650 && elapsed <= 3750) {
      const vt = clamp((elapsed - 2650) / 1000, 0, 1);
      const radius = (1 - easeInOutCubic(vt)) * 125 * sceneScale + 22 * sceneScale;
      const alpha = vt < 0.7 ? Math.min(1, vt * 3) : clamp(1 - (vt - 0.7) / 0.3, 0, 1);
      const baseAngle = vt * Math.PI * 4.2;

      ctx.save();
      ctx.translate(cx, cy - 26);
      ctx.globalAlpha = alpha;
      ctx.lineCap = 'round';

      // Cyan spiral arc
      ctx.beginPath();
      ctx.arc(0, 0, radius, baseAngle, baseAngle + Math.PI * 1.15);
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 6 * sceneScale * (1 - vt * 0.45);
      ctx.shadowColor = '#22d3ee';
      ctx.shadowBlur = 24;
      ctx.stroke();

      // Violet spiral arc
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.86, baseAngle + Math.PI, baseAngle + Math.PI * 2.1);
      ctx.strokeStyle = '#a855f7';
      ctx.lineWidth = 5 * sceneScale * (1 - vt * 0.45);
      ctx.shadowColor = '#c084fc';
      ctx.shadowBlur = 24;
      ctx.stroke();
      ctx.restore();

      if (vt >= 0.35 && !vortexBurstDone) {
        vortexBurstDone = true;
        spawnParticles(cx, cy - 26, 28, '#22d3ee', 3.6);
        spawnParticles(cx, cy - 26, 24, '#a855f7', 3.2);
      }
    }

    // STAGE 4 (3.12s -> 4.6s): Reveal Hexagonal FD Logo & "File Dragy" Wordmark
    if (elapsed >= 3120 && !logoShown) {
      logoShown = true;
      logoLockup.classList.add('is-visible');
    }

    // Update & render glowing particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vx *= 0.985;
      p.vy *= 0.985;
      p.alpha -= p.decay;

      if (p.alpha <= 0.01) {
        particles.splice(i, 1);
        continue;
      }

      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color;
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (elapsed >= TOTAL_DURATION_MS) {
      finishSplash();
      return;
    }

    rafId = requestAnimationFrame(frame);
  }

  rafId = requestAnimationFrame(frame);
}
