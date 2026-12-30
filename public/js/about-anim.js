/* ============================================================
   FileDraggy About Website — Full Interactive Animations
   - Kids Throw & Catch File Transfer Stage (Right -> Left & Bidirectional)
   - Scroll-Reveal Choreography (IntersectionObserver)
   - App Showcase Lightbox & Card Micro-Tilt
   ============================================================ */
(function () {
  'use strict';

  const FILE_PRESETS = {
    photo: {
      name: 'IMG_4092.JPG',
      size: '12.4 MB',
      speed: '68.4 MB/s',
      badge: 'JPG',
      accent: '#38bdf8',
      note: 'Photo caught! Image Sprinkler triggered & saved locally.'
    },
    video: {
      name: '4K_Promo.mp4',
      size: '148 MB',
      speed: '74.2 MB/s',
      badge: 'MP4',
      accent: '#a78bfa',
      note: '4K Video caught! Hyper 8 MB SCTP pipe · 0 KB Cloud.'
    },
    zip: {
      name: 'Project_Build.zip',
      size: '320 MB',
      speed: '81.6 MB/s',
      badge: 'ZIP',
      accent: '#34d399',
      note: 'Archive caught! 64 KB chunks streamed directly P2P.'
    },
    doc: {
      name: 'Design_Spec.pdf',
      size: '4.8 MB',
      speed: '62.0 MB/s',
      badge: 'PDF',
      accent: '#fbbf24',
      note: 'Document caught! File Flow Open & RAM buffer cleared.'
    }
  };

  function initKidsThrowStage() {
    const stage = document.getElementById('kidsTransferStage');
    if (!stage) return;

    const parcel = document.getElementById('flyingFileParcel');
    const parcelBadge = document.getElementById('parcelTypeBadge');
    const parcelName = document.getElementById('parcelFileName');
    const parcelSize = document.getElementById('parcelFileSize');
    const statusPill = document.getElementById('stageLiveStatus');
    const speedReadout = document.getElementById('stageSpeedReadout');
    const catchBurst = document.getElementById('catchSparkBurst');
    const autoBtn = document.getElementById('stageAutoToggle');
    const triggerButtons = document.querySelectorAll('[data-throw-type]');

    let isAnimating = false;
    let autoPlay = true;
    let autoTimer = null;
    let presetOrder = ['photo', 'video', 'zip', 'doc'];
    let orderIdx = 0;

    function spawnSparks(targetSide) {
      if (!catchBurst) return;
      catchBurst.innerHTML = '';
      catchBurst.classList.remove('is-left', 'is-right', 'is-bursting');
      catchBurst.classList.add(targetSide === 'left' ? 'is-left' : 'is-right');

      const colors = ['#ffffff', '#38bdf8', '#a78bfa', '#34d399', '#e2e8f0'];
      for (let i = 0; i < 14; i++) {
        const dot = document.createElement('span');
        dot.className = 'catch-spark';
        const angle = (Math.PI * 2 * i) / 14 + (Math.random() * 0.25);
        const dist = 28 + Math.random() * 44;
        dot.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
        dot.style.setProperty('--dy', `${Math.sin(angle) * dist}px`);
        dot.style.background = colors[i % colors.length];
        catchBurst.appendChild(dot);
      }
      // Force reflow then trigger
      void catchBurst.offsetWidth;
      catchBurst.classList.add('is-bursting');
    }

    function playThrow(typeKey, direction) {
      if (isAnimating) return;
      const key = FILE_PRESETS[typeKey] ? typeKey : 'photo';
      const dir = direction === 'ltr' ? 'ltr' : 'rtl'; // Default: Right kid throws -> Left kid catches
      const preset = FILE_PRESETS[key];

      isAnimating = true;
      stage.classList.remove(
        'phase-windup-rtl', 'phase-fly-rtl', 'phase-catch-left',
        'phase-windup-ltr', 'phase-fly-ltr', 'phase-catch-right'
      );

      if (parcelBadge) {
        parcelBadge.textContent = preset.badge;
        parcelBadge.style.borderColor = preset.accent;
      }
      if (parcelName) parcelName.textContent = preset.name;
      if (parcelSize) parcelSize.textContent = preset.size;
      if (speedReadout) speedReadout.textContent = preset.speed;
      if (statusPill) {
        statusPill.textContent = dir === 'rtl'
          ? `Right Kid tossing ${preset.name} → Left Kid...`
          : `Left Kid tossing ${preset.name} → Right Kid...`;
      }

      // Highlight active button
      triggerButtons.forEach((btn) => {
        const match = btn.getAttribute('data-throw-type') === key &&
          (btn.getAttribute('data-throw-dir') || 'rtl') === dir;
        btn.classList.toggle('is-active', match);
      });

      // Phase 1: Wind-up
      void stage.offsetWidth;
      stage.classList.add(dir === 'rtl' ? 'phase-windup-rtl' : 'phase-windup-ltr');

      setTimeout(() => {
        // Phase 2: Parabolic throw flight
        stage.classList.remove('phase-windup-rtl', 'phase-windup-ltr');
        stage.classList.add(dir === 'rtl' ? 'phase-fly-rtl' : 'phase-fly-ltr');
      }, 260);

      setTimeout(() => {
        // Phase 3: Catch + sparkle celebration
        stage.classList.remove('phase-fly-rtl', 'phase-fly-ltr');
        stage.classList.add(dir === 'rtl' ? 'phase-catch-left' : 'phase-catch-right');
        spawnSparks(dir === 'rtl' ? 'left' : 'right');
        if (statusPill) statusPill.textContent = `✓ ${preset.note}`;
      }, 1180);

      setTimeout(() => {
        stage.classList.remove('phase-catch-left', 'phase-catch-right');
        isAnimating = false;
      }, 2100);
    }

    function scheduleAuto() {
      clearInterval(autoTimer);
      if (!autoPlay) return;
      autoTimer = setInterval(() => {
        if (document.hidden || isAnimating) return;
        const nextKey = presetOrder[orderIdx % presetOrder.length];
        const dir = orderIdx % 3 === 2 ? 'ltr' : 'rtl';
        orderIdx += 1;
        playThrow(nextKey, dir);
      }, 4200);
    }

    triggerButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const type = btn.getAttribute('data-throw-type') || 'photo';
        const dir = btn.getAttribute('data-throw-dir') || 'rtl';
        if (btn.hasAttribute('data-scroll-stage')) {
          stage.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        playThrow(type, dir);
        scheduleAuto();
      });
    });

    if (autoBtn) {
      autoBtn.addEventListener('click', () => {
        autoPlay = !autoPlay;
        autoBtn.textContent = autoPlay ? 'Auto Play: ON' : 'Auto Play: OFF';
        autoBtn.classList.toggle('is-active', autoPlay);
        if (autoPlay) {
          scheduleAuto();
        } else {
          clearInterval(autoTimer);
        }
      });
    }

    // Play initial Right -> Left throw shortly after page opens
    setTimeout(() => {
      playThrow('photo', 'rtl');
      scheduleAuto();
    }, 650);
  }

  function initScrollReveal() {
    const items = document.querySelectorAll('[data-reveal]');
    if (!items.length) return;

    if (!('IntersectionObserver' in window)) {
      items.forEach((el) => el.classList.add('is-visible'));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const el = entry.target;
            const delay = Number(el.getAttribute('data-delay') || 0);
            if (delay > 0) {
              el.style.transitionDelay = `${delay}ms`;
            }
            el.classList.add('is-visible');
            observer.unobserve(el);
          }
        });
      },
      { threshold: 0.12, rootMargin: '0px 0px -30px 0px' }
    );

    items.forEach((el) => observer.observe(el));
  }

  function initShowcaseLightbox() {
    const modal = document.getElementById('showcaseLightbox');
    const modalImg = document.getElementById('lightboxImg');
    const modalTitle = document.getElementById('lightboxTitle');
    const modalCaption = document.getElementById('lightboxCaption');
    const closeBtn = document.getElementById('lightboxCloseBtn');
    if (!modal || !modalImg) return;

    document.querySelectorAll('[data-lightbox-src]').forEach((trigger) => {
      trigger.addEventListener('click', () => {
        modalImg.src = trigger.getAttribute('data-lightbox-src') || '';
        modalImg.alt = trigger.getAttribute('data-lightbox-title') || 'FileDraggy Preview';
        if (modalTitle) modalTitle.textContent = trigger.getAttribute('data-lightbox-title') || '';
        if (modalCaption) modalCaption.textContent = trigger.getAttribute('data-lightbox-caption') || '';
        modal.classList.remove('hidden');
      });
    });

    function close() {
      modal.classList.add('hidden');
    }

    if (closeBtn) closeBtn.addEventListener('click', close);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) close();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) close();
    });
  }

  function initCinemaControls() {
    const vid = document.getElementById('kidsConnectCinema');
    const replayBtn = document.getElementById('cinemaReplayBtn');
    const muteBtn = document.getElementById('cinemaMuteBtn');
    if (!vid) return;

    if (replayBtn) {
      replayBtn.addEventListener('click', () => {
        vid.currentTime = 0;
        vid.play().catch(() => {});
      });
    }

    if (muteBtn) {
      muteBtn.addEventListener('click', () => {
        vid.muted = !vid.muted;
        muteBtn.textContent = vid.muted ? '🔇 Sound Off' : '🔊 Sound On';
      });
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    initCinemaControls();
    initKidsThrowStage();
    initScrollReveal();
    initShowcaseLightbox();
  });
})();
