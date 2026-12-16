(function (global) {
  'use strict';

  const POP_SCALE = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5];
  const BURST_COLORS = ['#ffd166', '#ff9ebb', '#7ee0c6', '#ffe599', '#a5f3fc', '#f9a8d4'];
  const DEFAULT_GLYPHS = ['✦', '♥', '★', '♪'];

  let enabled = true;
  let actx = null;
  let noiseBuf = null;
  let fxLayer = null;
  const scheduled = new Set();

  function setEnabled(val) {
    enabled = Boolean(val);
    if (!enabled) cancelAll();
  }

  function isEnabled() {
    return enabled;
  }

  function cancelAll() {
    for (const id of scheduled) clearTimeout(id);
    scheduled.clear();
  }

  function after(ms, fn) {
    const id = setTimeout(() => {
      scheduled.delete(id);
      if (enabled) fn();
    }, ms);
    scheduled.add(id);
    return id;
  }

  function getAudioCtxClass() {
    if (!global) return null;
    return global.AudioContext || global.webkitAudioContext || null;
  }

  function unlock() {
    const AC = getAudioCtxClass();
    if (!AC) return null;
    if (!actx) {
      try {
        actx = new AC();
      } catch (_e) {
        return null;
      }
    }
    if (actx && actx.state === 'suspended' && typeof actx.resume === 'function') {
      try { actx.resume().catch(() => {}); } catch (_e) {}
    }
    return actx;
  }

  function tone(freq, dur = 0.08, type = 'triangle', vol = 0.16, freqEnd = null) {
    if (!enabled) return;
    const c = unlock();
    if (!c || c.state === 'suspended') return;
    try {
      const now = c.currentTime;
      const o = c.createOscillator();
      const g = c.createGain();
      const f0 = Math.max(40, Number(freq) || 440);
      const d = Math.max(0.02, Number(dur) || 0.08);
      const v = Math.max(0.005, Math.min(0.4, Number(vol) || 0.16));

      o.type = type || 'triangle';
      o.frequency.setValueAtTime(f0, now);
      if (freqEnd && Number.isFinite(freqEnd) && freqEnd > 20) {
        o.frequency.exponentialRampToValueAtTime(freqEnd, now + d);
      }

      g.gain.setValueAtTime(0.001, now);
      g.gain.exponentialRampToValueAtTime(v, now + Math.min(0.014, d * 0.28));
      g.gain.exponentialRampToValueAtTime(0.0008, now + d);

      o.connect(g);
      g.connect(c.destination);
      o.start(now);
      o.stop(now + d + 0.025);
    } catch (_e) {}
  }

  function playNoiseClick(dur = 0.045, vol = 0.11) {
    if (!enabled) return;
    const c = unlock();
    if (!c || c.state === 'suspended' || typeof c.createBuffer !== 'function') return;
    try {
      const len = Math.max(64, Math.floor(c.sampleRate * dur));
      if (!noiseBuf || noiseBuf.length !== len || noiseBuf.sampleRate !== c.sampleRate) {
        noiseBuf = c.createBuffer(1, len, c.sampleRate);
        const data = noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i += 1) {
          data[i] = (Math.random() * 2 - 1) * (1 - i / len);
        }
      }
      const src = c.createBufferSource();
      src.buffer = noiseBuf;
      const filter = c.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.value = 1800;
      const g = c.createGain();
      const now = c.currentTime;
      g.gain.setValueAtTime(vol, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + dur);
      src.connect(filter);
      filter.connect(g);
      g.connect(c.destination);
      src.start(now);
    } catch (_e) {}
  }

  function playTap() {
    tone(540, 0.048, 'sine', 0.1, 700);
  }

  function playPop(stepIndex = 0) {
    const idx = Math.max(0, Math.min(POP_SCALE.length - 1, Math.floor(Number(stepIndex) || 0)));
    const f = POP_SCALE[idx];
    tone(f * 0.88, 0.075, 'sine', 0.16, f * 1.16);
  }

  function playUnpop() {
    tone(520, 0.07, 'sine', 0.11, 350);
  }

  function playSparkle() {
    if (!enabled) return;
    [880, 1174.66, 1567.98].forEach((f, i) => {
      after(i * 48, () => tone(f, 0.13, 'triangle', 0.11, f * 1.06));
    });
  }

  function playStepForward() {
    if (!enabled) return;
    tone(587.33, 0.08, 'triangle', 0.13, 660);
    after(65, () => tone(880, 0.14, 'triangle', 0.14));
  }

  function playStepBack() {
    if (!enabled) return;
    tone(659.25, 0.07, 'sine', 0.12);
    after(60, () => tone(493.88, 0.12, 'sine', 0.11));
  }

  function playUnlock() {
    if (!enabled) return;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      after(i * 65, () => tone(f, 0.16, 'triangle', 0.15));
    });
  }

  function playCountdown(n) {
    if (!enabled) return;
    const base = n <= 1 ? 880 : n === 2 ? 659.25 : 523.25;
    tone(base, 0.13, 'triangle', 0.2);
    if (n <= 1) after(25, () => tone(base * 1.5, 0.14, 'sine', 0.09));
  }

  function playShutter() {
    if (!enabled) return;
    playNoiseClick(0.042, 0.14);
    tone(190, 0.055, 'triangle', 0.16, 92);
    after(42, () => {
      playNoiseClick(0.032, 0.11);
      tone(980, 0.05, 'sine', 0.1, 1320);
    });
  }

  function playFanfare() {
    if (!enabled) return;
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51];
    notes.forEach((f, i) => {
      after(i * 75, () => tone(f, i === notes.length - 1 ? 0.36 : 0.18, 'triangle', 0.15));
    });
  }

  function playCashRegister() {
    if (!enabled) return;
    tone(987.77, 0.08, 'triangle', 0.14);
    after(65, () => tone(1318.51, 0.22, 'sine', 0.15));
  }

  function playError() {
    if (!enabled) return;
    tone(300, 0.085, 'sawtooth', 0.08, 250);
    after(85, () => tone(235, 0.12, 'sawtooth', 0.075, 195));
  }

  function playMascotGiggle() {
    if (!enabled) return;
    [740, 987.77, 1174.66].forEach((f, i) => {
      after(i * 55, () => tone(f, 0.09, 'sine', 0.14, f * 1.12));
    });
  }

  // ==================== VISUAL MICRO-FX ====================
  function canAnimate() {
    if (typeof document === 'undefined') return false;
    if (document.documentElement?.dataset?.anim === 'off') return false;
    if (global && typeof global.matchMedia === 'function') {
      try {
        if (global.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
      } catch (_e) {}
    }
    return true;
  }

  function ensureFxLayer() {
    if (typeof document === 'undefined' || !document.body) return null;
    if (fxLayer && fxLayer.isConnected) return fxLayer;
    fxLayer = document.createElement('div');
    fxLayer.className = 'fx-layer';
    fxLayer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(fxLayer);
    return fxLayer;
  }

  function resolveCenter(targetOrCoords) {
    if (targetOrCoords && typeof targetOrCoords.getBoundingClientRect === 'function') {
      const r = targetOrCoords.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    if (targetOrCoords && Number.isFinite(targetOrCoords.x) && Number.isFinite(targetOrCoords.y)) {
      return { x: targetOrCoords.x, y: targetOrCoords.y };
    }
    const w = (global && global.innerWidth) || 800;
    const h = (global && global.innerHeight) || 600;
    return { x: w / 2, y: h / 2 };
  }

  function spawnBurst(targetOrCoords, opts = {}) {
    if (!canAnimate()) return;
    const layer = ensureFxLayer();
    if (!layer) return;
    const { x, y } = resolveCenter(targetOrCoords);
    const glyphs = Array.isArray(opts.glyphs) && opts.glyphs.length ? opts.glyphs : DEFAULT_GLYPHS;
    const count = Math.max(3, Math.min(16, Number(opts.count) || 7));
    const spread = Math.max(24, Math.min(160, Number(opts.spread) || 68));

    for (let i = 0; i < count; i += 1) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45;
      const dist = spread * (0.55 + Math.random() * 0.65);
      const dx = Math.round(Math.cos(angle) * dist);
      const dy = Math.round(Math.sin(angle) * dist - 14);
      const rot = Math.round((Math.random() - 0.5) * 90);
      const el = document.createElement('span');
      el.className = 'fx-particle';
      el.textContent = glyphs[i % glyphs.length];
      el.style.left = `${Math.round(x)}px`;
      el.style.top = `${Math.round(y)}px`;
      el.style.color = BURST_COLORS[i % BURST_COLORS.length];
      el.style.setProperty('--dx', `${dx}px`);
      el.style.setProperty('--dy', `${dy}px`);
      el.style.setProperty('--rot', `${rot}deg`);
      layer.appendChild(el);
      setTimeout(() => { try { el.remove(); } catch (_e) {} }, 780);
    }
  }

  function celebrate() {
    if (!canAnimate()) return;
    const layer = ensureFxLayer();
    if (!layer) return;
    const w = (global && global.innerWidth) || 1024;
    const total = 24;
    for (let i = 0; i < total; i += 1) {
      const p = document.createElement('span');
      p.className = 'fx-confetti';
      const startX = Math.round((0.12 + 0.76 * (i / (total - 1))) * w + (Math.random() - 0.5) * 32);
      const driftX = Math.round((Math.random() - 0.5) * 140);
      const fallY = Math.round(280 + Math.random() * 260);
      const rot = Math.round((Math.random() - 0.5) * 540);
      const delay = Math.round(Math.random() * 220);
      p.style.left = `${startX}px`;
      p.style.top = '-14px';
      p.style.background = BURST_COLORS[i % BURST_COLORS.length];
      p.style.animationDelay = `${delay}ms`;
      p.style.setProperty('--dx', `${driftX}px`);
      p.style.setProperty('--dy', `${fallY}px`);
      p.style.setProperty('--rot', `${rot}deg`);
      layer.appendChild(p);
      setTimeout(() => { try { p.remove(); } catch (_e) {} }, 1750);
    }
  }

  function pulsePop(el, className = 'fx-pop') {
    if (!el || !canAnimate()) return;
    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);
    clearTimeout(el._fxTimer);
    el._fxTimer = setTimeout(() => el.classList.remove(className), 520);
  }

  function showShotReaction(container, text) {
    if (!container || !canAnimate() || !text) return;
    const pill = document.createElement('span');
    pill.className = 'shot-reaction';
    pill.textContent = text;
    container.appendChild(pill);
    setTimeout(() => { try { pill.remove(); } catch (_e) {} }, 900);
  }

  const api = {
    setEnabled,
    isEnabled,
    unlock,
    cancelAll,
    tone,
    playTap,
    playPop,
    playUnpop,
    playSparkle,
    playStepForward,
    playStepBack,
    playUnlock,
    playCountdown,
    playShutter,
    playFanfare,
    playCashRegister,
    playError,
    playMascotGiggle,
    canAnimate,
    spawnBurst,
    celebrate,
    pulsePop,
    showShotReaction
  };

  if (global) global.BoothSfx = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
