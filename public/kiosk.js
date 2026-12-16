(function () {
  'use strict';
  const I18n = window.BoothI18n;
  const Studio = window.BoothStudio;
  const Sfx = window.BoothSfx;
  const SHOT_REACTIONS = ['✦ CUTE!', '♥ NICE!', '★ SPARK!', '♪ YAY!', '✦ SWEET!', '♥ PERFECT!'];
  const isDemoParam = new URLSearchParams(location.search).get('demo') === '1';
  const FILTERS = Studio.FILTERS;
  const $ = (id) => document.getElementById(id);
  const stages = { STANDBY: $('stage-standby'), CAPTURE: $('stage-capture'), SELECT_FILTER: $('stage-studio'), RESULT: $('stage-result') };
  const st = {
    stage: 'STANDBY', session: null, lastSession: null, frames: [], frameId: null, filterId: 'natural',
    layoutId: '4-grid', captureMode: '6-pick-4', shots: [], picked: [], activeSlot: 0, retakeUsed: false, retakingShotIdx: null,
    stickers: [], selectedStickerIdx: -1, caption: '', captionColor: '#2c2420',
    isCapturing: false, isSubmitting: false, captureAutoPending: false, runId: 0, demo: isDemoParam, stream: null, demoRaf: 0, ws: null, wsOk: false, wsReconnectTimer: null, camRetryTimer: null,
    autoTimer: null, autoSec: 45, stepTimer: null, stepTimerKind: '', stepTimerSec: 0, stepTimerOnTick: null, stepTimerOnExpire: null,
    frameCache: new Map(), lastKey: 0, audioTimers: [], setupCamGen: 0,
    setupToken: '', setupStream: null, setupDemoRaf: 0, setupSnapMode: false,
    cfg: {
      standbyHeadline: '', defaultLang: 'th', animationsEnabled: true, countdownSeconds: 3, shotDelayMs: 750,
      cameraQuality: 'hd', cameraDeviceId: '', cameraMirror: true, soundEnabled: true, flashEnabled: true, allowRetake: true,
      defaultFilter: 'natural', filterBrightness: 1.03, filterContrast: 1.0, filterSaturation: 1.06, gifEnabled: true, stampDate: true,
      lowRamMode: true, featureSingleRetake: true, featureStudioStickers: true, featureMp4Video: true, featureResultExtend: true,
      price1Copy: 100, price2Copies: 150, priceDigital: 60,
      boothRulesText: '', rulesTimeoutSeconds: 20, captureReadySeconds: 30, studioPickSeconds: 60, studioDecorateSeconds: 60
    }
  };
  const CAM_RES = { sd: [960, 540], hd: [1280, 720], fhd: [1920, 1080] };

  function clearAudioTimers() {
    if (Sfx) Sfx.cancelAll();
    while (st.audioTimers.length) clearTimeout(st.audioTimers.pop());
  }
  function parseFlagSvg(svgStr) {
    if (!svgStr) return null;
    try {
      const doc = new DOMParser().parseFromString(String(svgStr), 'image/svg+xml');
      const el = doc && doc.documentElement;
      return el && el.nodeName.toLowerCase() === 'svg' ? document.importNode(el, true) : null;
    } catch (_e) { return null; }
  }
  function unlockAudio() {
    return Sfx ? Sfx.unlock() : null;
  }
  function tone(freq, dur, type, vol) {
    if (!st.cfg.soundEnabled || !Sfx) return;
    Sfx.setEnabled(true);
    Sfx.tone(freq, dur, type, vol);
  }
  const playShutter = () => { if (st.cfg.soundEnabled && Sfx) Sfx.playShutter(); };
  const playChime = () => { if (st.cfg.soundEnabled && Sfx) Sfx.playFanfare(); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const frameUrl = (f) => (f && (f.url || (f.filename ? '/media/frames/' + encodeURIComponent(f.filename) : ''))) || '';
  const curFrame = () => st.frames.find((f) => f.id === st.frameId) || st.frames.find((f) => f.layout === st.layoutId) || null;
  const curFilter = () => FILTERS.find((f) => f.id === st.filterId) || FILTERS[0];
  const buildFilterCss = (filterId = st.filterId, cfg = st.cfg) => {
    const b = cfg.filterBrightness ?? 1.03, c = cfg.filterContrast ?? 1.0, s = cfg.filterSaturation ?? 1.06;
    if (filterId === 'soft-glow') return `brightness(${(b * 1.06).toFixed(2)}) contrast(${(0.95 * c).toFixed(2)}) saturate(${s})`;
    if (filterId === 'zine-bw') return `grayscale(1) brightness(${b}) contrast(${(1.45 * c).toFixed(2)})`;
    if (filterId === 'vintage') return `sepia(0.32) brightness(${b}) contrast(${(1.06 * c).toFixed(2)}) saturate(${(s * 0.77).toFixed(2)})`;
    return `brightness(${b}) contrast(${c}) saturate(${s})`;
  };
  const copiesText = (c) => (Number(c) <= 0 ? I18n.t('copiesDigital') : I18n.t('copiesPrint', { n: c }));

  function stopStepTimer() {
    if (st.stepTimer) { clearInterval(st.stepTimer); st.stepTimer = null; }
    st.stepTimerKind = '';
    st.stepTimerSec = 0;
    st.stepTimerOnTick = null;
    st.stepTimerOnExpire = null;
  }
  function startStepTimer(kind, seconds, onTick, onExpire) {
    stopStepTimer();
    st.stepTimerKind = kind;
    st.stepTimerSec = Math.max(1, Math.round(Number(seconds) || 1));
    st.stepTimerOnTick = onTick || null;
    st.stepTimerOnExpire = onExpire || null;
    if (st.stepTimerOnTick) st.stepTimerOnTick(st.stepTimerSec);
    st.stepTimer = setInterval(() => {
      if (isSetupModalOpen()) return;
      st.stepTimerSec = Math.max(0, st.stepTimerSec - 1);
      if (st.stepTimerOnTick) st.stepTimerOnTick(st.stepTimerSec);
      if (st.stepTimerSec <= 0) {
        const expireFn = st.stepTimerOnExpire;
        stopStepTimer();
        if (expireFn) expireFn();
      }
    }, 1000);
  }
  function updateRulesTimerPill(sec) {
    const pill = $('rules-timer-pill');
    if (!pill) return;
    const s = Math.max(0, Math.round(Number(sec) || 0));
    pill.textContent = I18n.t('rulesTimer', { s });
    pill.classList.toggle('warn-pulse', s <= 5);
  }
  function updateCaptureReadyPill(sec) {
    const pill = $('capture-ready-pill');
    if (!pill) return;
    const s = Math.max(0, Math.round(Number(sec) || 0));
    pill.textContent = I18n.t('captureReadyTimer', { s });
    pill.classList.toggle('warn-pulse', s <= 5);
  }
  function renderRulesList() {
    const list = $('rules-list');
    if (!list) return;
    list.replaceChildren();
    const customLines = String(st.cfg.boothRulesText || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (customLines.length) {
      customLines.forEach((line) => {
        const li = document.createElement('li');
        li.textContent = line;
        list.appendChild(li);
      });
      return;
    }
    const shots = st.captureMode === '4-direct' ? 4 : 6;
    const cd = Math.max(2, Math.min(5, Number(st.cfg.countdownSeconds) || 3));
    [
      I18n.t('rule1', { shots }),
      I18n.t('rule2', { cd }),
      I18n.t('rule3'),
      I18n.t('rule4')
    ].forEach((txt) => {
      const li = document.createElement('li');
      li.textContent = txt;
      list.appendChild(li);
    });
  }
  function startCaptureReadyTimer() {
    st.captureAutoPending = false;
    const secs = Math.max(10, Math.min(180, Math.round(Number(st.cfg.captureReadySeconds) || 30)));
    updateCaptureReadyPill(secs);
    startStepTimer('captureReady', secs, updateCaptureReadyPill, () => {
      if (st.stage !== 'CAPTURE' || st.isCapturing || !$('rules-modal').classList.contains('hidden')) return;
      if (st.demo || st.stream) runCaptureSequence();
      else st.captureAutoPending = true;
    });
  }
  function confirmRulesModal() {
    $('rules-modal').classList.add('hidden');
    if (st.stage === 'CAPTURE' && !st.isCapturing) startCaptureReadyTimer();
    else stopStepTimer();
  }
  function openRulesModal() {
    renderRulesList();
    $('rules-modal').classList.remove('hidden');
    const secs = Math.max(5, Math.min(120, Math.round(Number(st.cfg.rulesTimeoutSeconds) || 20)));
    startStepTimer('rules', secs, updateRulesTimerPill, confirmRulesModal);
  }

  function renderLangButtons() {
    const cur = I18n.getLang();
    $('lang-grid').querySelectorAll('.lang-card').forEach((b) => {
      const sel = b.dataset.lang === cur;
      b.classList.toggle('selected', sel);
      b.setAttribute('aria-pressed', sel ? 'true' : 'false');
    });
  }
  function renderStandbyPrices() {
    const box = $('standby-prices');
    if (!box) return;
    const items = [
      { key: 'price1Copy', val: Number(st.cfg.price1Copy) },
      { key: 'price2Copies', val: Number(st.cfg.price2Copies) },
      { key: 'priceDigital', val: Number(st.cfg.priceDigital) }
    ].filter((p) => Number.isFinite(p.val) && p.val > 0);
    if (!items.length) { box.replaceChildren(); box.classList.add('hidden'); return; }
    const nodes = items.map((p) => {
      const span = document.createElement('span');
      span.className = 'pill price-pill';
      span.textContent = I18n.t(p.key, { price: p.val });
      return span;
    });
    box.replaceChildren(...nodes);
    box.classList.remove('hidden');
  }
  function applyTranslations() {
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = I18n.t(el.getAttribute('data-i18n')); });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.placeholder = I18n.t(el.getAttribute('data-i18n-placeholder')); });
    if (st.cfg.standbyHeadline) { const sb = document.querySelector('.status-banner [data-i18n="standbyTitle"]'); if (sb) sb.textContent = st.cfg.standbyHeadline; }
    const info = I18n.getLangInfo();
    const flagSvg = parseFlagSvg(I18n.FLAGS[info.code]);
    $('lang-flag').replaceChildren(...(flagSvg ? [flagSvg] : []));
    $('lang-code').textContent = info.short;
    $('conn-text').textContent = I18n.t(st.wsOk ? 'wsConnected' : 'wsConnecting');
    renderLangButtons();
    renderStandbyPrices();
    if (st.session) {
      const ct = copiesText(st.session.copies);
      $('capture-copies-pill').textContent = ct; $('studio-copies-pill').textContent = ct;
    }
    if (!$('rules-modal').classList.contains('hidden')) {
      renderRulesList();
      updateRulesTimerPill(st.stepTimerSec);
    }
    if (st.stage === 'CAPTURE' && !st.isCapturing && st.stepTimerKind === 'captureReady') {
      updateCaptureReadyPill(st.stepTimerSec);
    }
    if (st.stage === 'SELECT_FILTER') {
      Studio.render();
      Studio.updateTimerPill(st.stepTimerSec);
    }
    if (st.stage === 'RESULT' && st.lastSession) renderResult(st.lastSession);
  }
  function setStage(name) {
    st.stage = name;
    Object.keys(stages).forEach((k) => stages[k].classList.toggle('active', k === name));
    $('btn-lang').classList.toggle('hidden', name === 'CAPTURE' || name === 'RESULT');
  }
  function buildSampleArtUri(cardIdx, layout) {
    const palettes = [
      ['#ffe5ec', '#ffb3c6', '#ff8fab', '#3d2c2e'],
      ['#fff3d6', '#ffd166', '#f4a261', '#2c211b'],
      ['#e2f5ee', '#7ee0c6', '#56cfe1', '#1f2d2b']
    ];
    const slots = Studio.getSlots(layout || '4-grid');
    const scenes = slots.map((slot, i) => {
      const pal = palettes[(cardIdx + slot.s + i) % palettes.length];
      const cx = slot.x + slot.w / 2;
      const cy = slot.y + slot.h * 0.56;
      const r = Math.min(slot.w, slot.h) * 0.25;
      const acc = slot.s === 0
        ? `<text x="${slot.x + slot.w * 0.16}" y="${slot.y + slot.h * 0.22}" font-size="${Math.round(r * 0.45)}" fill="${pal[2]}">✦</text>`
        : slot.s === 1
          ? `<circle cx="${cx - r * 0.35}" cy="${cy - r * 0.12}" r="${Math.round(r * 0.22)}" fill="none" stroke="${pal[3]}" stroke-width="8"/><circle cx="${cx + r * 0.35}" cy="${cy - r * 0.12}" r="${Math.round(r * 0.22)}" fill="none" stroke="${pal[3]}" stroke-width="8"/><line x1="${cx - r * 0.13}" y1="${cy - r * 0.12}" x2="${cx + r * 0.13}" y2="${cy - r * 0.12}" stroke="${pal[3]}" stroke-width="7"/>`
          : slot.s === 2
            ? `<text x="${slot.x + slot.w * 0.78}" y="${slot.y + slot.h * 0.24}" font-size="${Math.round(r * 0.5)}" fill="${pal[2]}">♥</text>`
            : `<text x="${slot.x + slot.w * 0.15}" y="${slot.y + slot.h * 0.23}" font-size="${Math.round(r * 0.44)}" fill="${pal[2]}">★</text>`;
      return `<g>
        <rect x="${slot.x}" y="${slot.y}" width="${slot.w}" height="${slot.h}" fill="${pal[0]}"/>
        <circle cx="${slot.x + slot.w * 0.82}" cy="${slot.y + slot.h * 0.22}" r="${Math.round(r * 0.48)}" fill="${pal[1]}" opacity="0.55"/>
        <path d="M${cx - r * 1.15} ${slot.y + slot.h} Q${cx} ${cy + r * 0.45} ${cx + r * 1.15} ${slot.y + slot.h} Z" fill="${pal[2]}"/>
        <circle cx="${cx}" cy="${cy - r * 0.15}" r="${r}" fill="#fff7ed" stroke="${pal[3]}" stroke-width="7"/>
        <circle cx="${cx - r * 0.34}" cy="${cy - r * 0.2}" r="${Math.max(6, Math.round(r * 0.1))}" fill="${pal[3]}"/>
        <circle cx="${cx + r * 0.34}" cy="${cy - r * 0.2}" r="${Math.max(6, Math.round(r * 0.1))}" fill="${pal[3]}"/>
        <circle cx="${cx - r * 0.5}" cy="${cy + r * 0.04}" r="${Math.round(r * 0.14)}" fill="${pal[1]}" opacity="0.8"/>
        <circle cx="${cx + r * 0.5}" cy="${cy + r * 0.04}" r="${Math.round(r * 0.14)}" fill="${pal[1]}" opacity="0.8"/>
        <path d="M${cx - r * 0.26} ${cy + r * 0.15} Q${cx} ${cy + r * 0.42} ${cx + r * 0.26} ${cy + r * 0.15}" fill="none" stroke="${pal[3]}" stroke-width="7" stroke-linecap="round"/>
        ${acc}
      </g>`;
    }).join('');
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1240 1748">${scenes}</svg>`);
  }
  function renderStandbyShowcase() {
    const box = $('standby-showcase');
    const items = st.frames.slice(0, 3);
    if (!items.length) {
      const card = document.createElement('div');
      card.className = 'polaroid p1';
      const inner = document.createElement('div');
      inner.className = 'polaroid-inner';
      const art = document.createElement('img');
      art.className = 'polaroid-art';
      art.alt = '';
      art.src = buildSampleArtUri(0, '4-grid');
      inner.appendChild(art);
      card.appendChild(inner);
      box.replaceChildren(card);
      return;
    }
    const cards = items.map((f, idx) => {
      const card = document.createElement('div');
      card.className = 'polaroid p' + idx;
      const inner = document.createElement('div');
      inner.className = 'polaroid-inner';
      const art = document.createElement('img');
      art.className = 'polaroid-art';
      art.alt = '';
      art.src = buildSampleArtUri(idx, f.layout);
      const fr = document.createElement('img');
      fr.className = 'polaroid-frame';
      fr.alt = '';
      fr.src = frameUrl(f);
      inner.replaceChildren(art, fr);
      card.appendChild(inner);
      return card;
    });
    box.replaceChildren(...cards);
  }
  function clearShots() {
    st.shots.forEach((s) => {
      try { if (s && s.url) URL.revokeObjectURL(s.url); } catch (_e) {}
      if (s) { s.clipFrames = null; s.img = null; s.blob = null; }
    });
    st.shots = []; st.picked = []; st.activeSlot = 0; st.retakingShotIdx = null;
    st.stickers = []; st.selectedStickerIdx = -1; st.caption = '';
    $('capture-strip').replaceChildren(); $('capture-strip').classList.add('hidden');
  }
  function stopCamera() {
    if (st.camRetryTimer) { clearTimeout(st.camRetryTimer); st.camRetryTimer = null; }
    if (st.demoRaf) { cancelAnimationFrame(st.demoRaf); st.demoRaf = 0; }
    if (st.stream) { st.stream.getTracks().forEach((t) => { try { t.onended = null; t.stop(); } catch (_e) {} }); st.stream = null; }
    $('cam-video').srcObject = null;
  }
  async function reportCameras() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cameras = devices
        .filter((d) => d.kind === 'videoinput' && d.deviceId)
        .map((d, i) => ({ deviceId: d.deviceId, label: d.label || ('Camera ' + (i + 1)) }));
      if (st.ws && st.ws.readyState === WebSocket.OPEN) {
        st.ws.send(JSON.stringify({ type: 'KIOSK_CAMERAS', payload: { cameras } }));
      }
    } catch (_e) {}
  }
  function drawDemoLoop(cv, onFrameId) {
    const ctx = cv.getContext('2d'), t0 = performance.now();
    const draw = (now) => {
      const t = (now - t0) / 1000, w = cv.width, h = cv.height, dx = Math.sin(t) * 20;
      ctx.fillStyle = '#24242b'; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#383844'; ctx.beginPath(); ctx.arc(w / 2 + dx, h * 0.45, 130, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#f5f5f4'; ctx.beginPath(); ctx.arc(w / 2 + dx, h * 0.43, 88, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#111'; ctx.beginPath();
      ctx.arc(w / 2 - 28 + dx, h * 0.41, 9, 0, Math.PI * 2); ctx.arc(w / 2 + 28 + dx, h * 0.41, 9, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = 6; ctx.strokeStyle = '#111'; ctx.beginPath(); ctx.arc(w / 2 + dx, h * 0.44, 34, 0.2 * Math.PI, 0.8 * Math.PI); ctx.stroke();
      onFrameId(requestAnimationFrame(draw));
    };
    onFrameId(requestAnimationFrame(draw));
  }
  function describeCameraError(err) {
    if (!window.isSecureContext) {
      const localUrl = location.port ? 'http://localhost:' + location.port : 'http://localhost';
      return I18n.t('camErrInsecure', { url: localUrl });
    }
    const name = err && err.name ? String(err.name) : '';
    const msg = err && err.message ? String(err.message) : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return I18n.t('camErrDenied');
    if (name === 'NotReadableError' || name === 'TrackStartError') return I18n.t('camErrBusy');
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return I18n.t('camErrNotFound');
    if (name && msg) return `${name}: ${msg}`;
    if (msg) return msg;
    return I18n.t('camError');
  }
  async function acquireCameraStream(deviceId, quality) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('MediaDevices unavailable');
    }
    const [rw, rh] = CAM_RES[quality] || CAM_RES.hd;
    const attempts = [];
    if (deviceId) {
      attempts.push({ video: { deviceId: { exact: deviceId }, width: { ideal: rw }, height: { ideal: rh } }, audio: false });
      attempts.push({ video: { deviceId: { exact: deviceId } }, audio: false });
    }
    attempts.push({ video: { width: { ideal: rw }, height: { ideal: rh } }, audio: false });
    attempts.push({ video: true, audio: false });
    let lastErr = null;
    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastErr = err;
        if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) throw err;
      }
    }
    throw lastErr || new Error('Camera unavailable');
  }
  async function startCamera() {
    if (st.demo) {
      $('cam-fallback').classList.add('hidden'); $('cam-video').classList.add('hidden');
      const cv = $('demo-canvas');
      cv.classList.remove('hidden');
      if (st.demoRaf) cancelAnimationFrame(st.demoRaf);
      drawDemoLoop(cv, (id) => { st.demoRaf = id; });
      if (st.captureAutoPending && st.stage === 'CAPTURE' && !st.isCapturing && $('rules-modal').classList.contains('hidden')) {
        st.captureAutoPending = false;
        runCaptureSequence();
      }
      return;
    }
    if (st.stream) {
      const hasLive = st.stream.getVideoTracks().some((t) => t.readyState === 'live');
      if (hasLive) return;
      stopCamera();
    }
    $('cam-error-msg').textContent = I18n.t('camError');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $('cam-error-msg').textContent = describeCameraError(null);
      $('cam-fallback').classList.remove('hidden');
      return;
    }
    try {
      const stream = await acquireCameraStream(st.cfg.cameraDeviceId, st.cfg.cameraQuality);
      if (st.stage === 'STANDBY' || st.demo) { stream.getTracks().forEach((t) => t.stop()); return; }
      st.stream = stream;
      const track = stream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          if (st.stream !== stream) return;
          stopCamera();
          if (st.stage === 'CAPTURE' && !st.demo) {
            $('cam-error-msg').textContent = I18n.t('camReconnecting');
            $('cam-fallback').classList.remove('hidden');
            st.camRetryTimer = setTimeout(() => {
              st.camRetryTimer = null;
              if (st.stage === 'CAPTURE' && !st.demo && !st.stream) startCamera();
            }, 2000);
          }
        };
      }
      const vid = $('cam-video');
      vid.srcObject = stream;
      vid.muted = true;
      vid.playsInline = true;
      vid.style.transform = st.cfg.cameraMirror === false ? 'none' : 'scaleX(-1)';
      vid.classList.remove('hidden'); $('demo-canvas').classList.add('hidden'); $('cam-fallback').classList.add('hidden');
      await vid.play().catch(() => {});
      reportCameras();
      if (st.captureAutoPending && st.stage === 'CAPTURE' && !st.isCapturing && $('rules-modal').classList.contains('hidden')) {
        st.captureAutoPending = false;
        runCaptureSequence();
      }
    } catch (err) {
      $('cam-error-msg').textContent = describeCameraError(err);
      $('cam-fallback').classList.remove('hidden');
    }
  }
  function enterCaptureStage(opts) {
    stopStepTimer();
    st.captureAutoPending = false;
    const total = st.captureMode === '4-direct' ? 4 : 6;
    $('capture-shot-pill').textContent = I18n.t('shotProgress', { n: 1, total });
    $('capture-copies-pill').textContent = copiesText(st.session && st.session.copies);
    $('cam-start-bar').classList.remove('hidden'); $('countdown-box').classList.add('hidden');
    setStage('CAPTURE');
    startCamera();
    if (opts && opts.skipRules) {
      $('rules-modal').classList.add('hidden');
      startCaptureReadyTimer();
    } else {
      openRulesModal();
    }
  }
  let clipCanvas = null;
  let snapCanvas = null;
  function snapClipFrame() {
    return new Promise((resolve) => {
      const useDemo = st.demo || !st.stream;
      const src = useDemo ? $('demo-canvas') : $('cam-video');
      if (!useDemo && (!src.videoWidth || !src.videoHeight)) return resolve(null);
      const sw = (useDemo ? src.width : src.videoWidth) || 1280;
      const sh = (useDemo ? src.height : src.videoHeight) || 720;
      if (!sw || !sh) return resolve(null);
      const targetW = 320;
      const targetH = Math.max(1, Math.round(targetW * (sh / sw)));
      if (!clipCanvas) clipCanvas = document.createElement('canvas');
      if (clipCanvas.width !== targetW) clipCanvas.width = targetW;
      if (clipCanvas.height !== targetH) clipCanvas.height = targetH;
      const ctx = clipCanvas.getContext('2d');
      if (!ctx) return resolve(null);
      if (!useDemo && st.cfg.cameraMirror !== false) ctx.setTransform(-1, 0, 0, 1, targetW, 0);
      else ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(src, 0, 0, targetW, targetH);
      clipCanvas.toBlob((blob) => resolve(blob || null), 'image/jpeg', 0.72);
    });
  }
  function snapShot() {
    return new Promise((resolve, reject) => {
      const useDemo = st.demo || !st.stream;
      const src = useDemo ? $('demo-canvas') : $('cam-video');
      if (!useDemo && (!src.videoWidth || !src.videoHeight)) return reject(new Error('Camera not ready'));
      const w = (useDemo ? src.width : src.videoWidth) || 1280, h = (useDemo ? src.height : src.videoHeight) || 720;
      if (!snapCanvas) snapCanvas = document.createElement('canvas');
      snapCanvas.width = w; snapCanvas.height = h;
      const ctx = snapCanvas.getContext('2d');
      if (!ctx) return reject(new Error('Canvas error'));
      if (!useDemo && st.cfg.cameraMirror !== false) { ctx.setTransform(-1, 0, 0, 1, w, 0); }
      else ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(src, 0, 0, w, h);
      snapCanvas.toBlob((blob) => {
        snapCanvas.width = 0; snapCanvas.height = 0;
        if (!blob) return reject(new Error('Capture failed'));
        const url = URL.createObjectURL(blob), img = new Image();
        img.onload = () => resolve({ blob, url, img }); img.onerror = () => resolve({ blob, url, img: null }); img.src = url;
      }, 'image/jpeg', 0.92);
    });
  }
  function retakeSingleShot(shotIdx) {
    if (st.stage !== 'SELECT_FILTER' || st.isCapturing || st.isSubmitting) return;
    if (shotIdx < 0 || shotIdx >= st.shots.length) return;
    st.retakingShotIdx = shotIdx;
    st.retakeUsed = true;
    enterCaptureStage({ skipRules: true });
    $('capture-shot-pill').textContent = I18n.t('retakeShotTitle', { n: shotIdx + 1 });
  }
  async function runCaptureSequence() {
    if (st.stage !== 'CAPTURE' || st.isCapturing || !st.session || (!st.demo && !st.stream)) return;
    if (!$('rules-modal').classList.contains('hidden')) return;
    stopStepTimer();
    st.captureAutoPending = false;
    unlockAudio();
    const isSingleRetake = Number.isInteger(st.retakingShotIdx) && st.retakingShotIdx >= 0 && st.retakingShotIdx < st.shots.length;
    const runId = ++st.runId; st.isCapturing = true;
    if (!isSingleRetake) clearShots();
    $('cam-start-bar').classList.add('hidden');
    $('capture-strip').classList.toggle('hidden', isSingleRetake);
    let clipTimer = null;
    try {
      const capRes = await fetch('/api/sessions/' + encodeURIComponent(st.session.id) + '/capturing', { method: 'POST' });
      if (!capRes.ok) {
        st.isCapturing = false;
        $('cam-start-bar').classList.remove('hidden');
        $('capture-strip').classList.add('hidden');
        fetchState();
        return;
      }
      const total = st.captureMode === '4-direct' ? 4 : 6;
      const indices = isSingleRetake ? [st.retakingShotIdx] : Array.from({ length: total }, (_, k) => k);
      const recordClips = st.cfg.gifEnabled !== false || st.cfg.featureMp4Video !== false;
      const lowRam = st.cfg.lowRamMode !== false;
      const maxBurst = lowRam ? 10 : 18;
      const burstIntervalMs = lowRam ? 160 : 110;

      for (const i of indices) {
        if (st.runId !== runId) return;
        $('capture-shot-pill').textContent = I18n.t('shotProgress', { n: i + 1, total });
        $('countdown-shot').textContent = I18n.t('shotProgress', { n: i + 1, total });
        const hintEl = document.querySelector('.countdown-hint');
        if (hintEl) hintEl.textContent = I18n.t('pose' + ((i % 6) + 1));
        $('countdown-box').classList.remove('hidden');

        const cdMax = Math.max(2, Math.min(5, Number(st.cfg.countdownSeconds) || 3));
        const clipFrames = [];
        const clipPending = [];
        if (recordClips) {
          const capturePreFrame = () => {
            if (st.runId !== runId || clipPending.length >= maxBurst) return;
            const p = snapClipFrame().then((blob) => {
              if (blob && st.runId === runId && clipFrames.length < maxBurst) clipFrames.push(blob);
            }).catch(() => {});
            clipPending.push(p);
          };
          clipTimer = setInterval(capturePreFrame, burstIntervalMs);
        }

        try {
          for (let c = cdMax; c >= 1; c--) {
            if (st.runId !== runId) return;
            const numEl = $('countdown-num'); numEl.textContent = String(c);
            numEl.style.animation = 'none'; void numEl.offsetWidth; numEl.style.animation = '';
            const ringEl = $('countdown-ring');
            if (ringEl) { ringEl.classList.remove('ring-pulse'); void ringEl.offsetWidth; ringEl.classList.add('ring-pulse'); }
            if (Sfx) Sfx.playCountdown(c); else tone(c === 1 ? 880 : 580, 0.12, 'triangle', 0.22);
            await sleep(1000);
          }
        } finally {
          if (clipTimer) { clearInterval(clipTimer); clipTimer = null; }
        }
        if (st.runId !== runId) return;
        if (clipPending.length) await Promise.all(clipPending);
        if (st.runId !== runId) return;

        $('countdown-box').classList.add('hidden'); playShutter();
        if (st.cfg.flashEnabled !== false) { $('cam-flash').classList.remove('on'); void $('cam-flash').offsetWidth; $('cam-flash').classList.add('on'); }
        const camWrap = document.querySelector('#stage-capture .cam-wrap');
        if (Sfx && camWrap) Sfx.showShotReaction(camWrap, SHOT_REACTIONS[i % SHOT_REACTIONS.length]);
        const [shot, finalClip] = await Promise.all([snapShot(), recordClips ? snapClipFrame() : Promise.resolve(null)]);
        if (st.runId !== runId) { URL.revokeObjectURL(shot.url); return; }
        if (finalClip) clipFrames.push(finalClip);
        shot.clipFrames = clipFrames;
        if (isSingleRetake) {
          const old = st.shots[i];
          try { if (old && old.url) URL.revokeObjectURL(old.url); } catch (_e) {}
          if (old) old.clipFrames = null;
          st.shots[i] = shot;
        } else {
          st.shots.push(shot);
          const thumb = document.createElement('img'); thumb.src = shot.url; $('capture-strip').appendChild(thumb);
        }
        await sleep(Math.max(300, Number(st.cfg.shotDelayMs) || 750));
      }
      if (st.runId !== runId) return;
      st.retakingShotIdx = null;
      st.isCapturing = false; stopCamera();
      if (isSingleRetake) {
        setStage('SELECT_FILTER');
        Studio.goToStep('pick');
      } else {
        enterStudioStage();
      }
    } catch (_e) {
      if (clipTimer) { clearInterval(clipTimer); clipTimer = null; }
      if (st.runId !== runId) return;
      st.isCapturing = false;
      $('countdown-box').classList.add('hidden');
      $('cam-start-bar').classList.remove('hidden');
      if (!st.demo) {
        stopCamera();
        $('cam-error-msg').textContent = I18n.t('camReconnecting');
        $('cam-fallback').classList.remove('hidden');
        startCamera();
      } else {
        startCaptureReadyTimer();
      }
    } finally {
      if (clipTimer) { clearInterval(clipTimer); clipTimer = null; }
    }
  }
  function loadFrameImg(url) {
    if (!url) return Promise.resolve(null);
    if (st.frameCache.has(url)) return Promise.resolve(st.frameCache.get(url));
    return new Promise((r) => { const i = new Image(); i.onload = () => { st.frameCache.set(url, i); r(i); }; i.onerror = () => r(null); i.src = url; });
  }
  function enterStudioStage() {
    setStage('SELECT_FILTER');
    Studio.enter();
  }

  async function submitComplete() {
    if (st.isSubmitting || !st.session || !Studio.allSlotsFilled(st)) return;
    st.isSubmitting = true;
    stopStepTimer();
    const frame = curFrame();
    const layoutId = (frame && Studio.getPhotoCount(frame.layout) === Studio.getPhotoCount(st.layoutId) ? frame.layout : st.layoutId) || '4-grid';
    $('processing-overlay').classList.remove('hidden'); $('studio-error').classList.add('hidden');
    const fd = new FormData();
    const clipCounts = [];
    const sendClips = st.cfg.gifEnabled !== false || st.cfg.featureMp4Video !== false;
    st.picked.forEach((idx, i) => {
      const shot = st.shots[idx];
      fd.append('photos', shot.blob, 'shot-' + (i + 1) + '.jpg');
      const frames = sendClips && Array.isArray(shot && shot.clipFrames) ? shot.clipFrames.filter(Boolean) : [];
      clipCounts.push(frames.length);
      frames.forEach((clipBlob, fIdx) => {
        fd.append('clips', clipBlob, 'clip-' + (i + 1) + '-' + (fIdx + 1) + '.jpg');
      });
    });
    if (clipCounts.some((c) => c > 0)) {
      fd.append('clipCounts', JSON.stringify(clipCounts));
    }
    if (typeof Studio.exportOverlayBlob === 'function') {
      try {
        const ovBlob = await Studio.exportOverlayBlob();
        if (ovBlob) fd.append('overlay', ovBlob, 'overlay.png');
      } catch (_e) {}
    }
    fd.append('layout', layoutId);
    if (frame) fd.append('frameId', frame.id);
    fd.append('filter', st.filterId);
    try {
      const res = await fetch('/api/sessions/' + encodeURIComponent(st.session.id) + '/complete', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'Upload error');
      $('processing-overlay').classList.add('hidden');
      st.isSubmitting = false;
      st.lastSession = data.session; playChime();
      if (Sfx) Sfx.celebrate();
      enterResultStage(data.session, data.printResult, data.autoLockSeconds);
    } catch (err) {
      st.isSubmitting = false;
      $('processing-overlay').classList.add('hidden');
      if (st.stage === 'SELECT_FILTER') Studio.render();
      $('studio-error').textContent = err.message; $('studio-error').classList.remove('hidden');
    }
  }
  Studio.init({
    st,
    $,
    I18n,
    Sfx,
    unlockAudio,
    tone,
    frameUrl,
    loadFrameImg,
    buildFilterCss,
    copiesText,
    onStartStepTimer: startStepTimer,
    onStopStepTimer: stopStepTimer,
    onRetakeSingleShot: retakeSingleShot,
    onComplete: submitComplete
  });
  function renderResult(s, printRes) {
    $('result-photo').src = s.photoUrl || '';
    $('result-gif').src = s.gifUrl || '';
    const mp4El = $('result-mp4');
    if (mp4El) {
      mp4El.src = s.mp4Url || '';
    }
    $('result-qr').src = s.qrDataUrl || ''; $('result-url').textContent = s.downloadUrl || '';
    const hasWifi = Boolean(s.wifiQrDataUrl && s.wifiSsid);
    $('wifi-qr-card').classList.toggle('hidden', !hasWifi);
    $('result-dl-step').classList.toggle('hidden', !hasWifi);
    $('result-wifi-remind').classList.toggle('hidden', hasWifi);
    if (hasWifi) { $('result-wifi-qr').src = s.wifiQrDataUrl; $('result-wifi-label').textContent = I18n.t('wifiStep1', { ssid: s.wifiSsid }); }
    const copies = Number(s.copiesRequested != null ? s.copiesRequested : (s.printCount || 0));
    let msg = I18n.t('printDigital');
    if (printRes && printRes.failed) msg = I18n.t('printFailed');
    else if (copies > 0) msg = I18n.t(printRes && printRes.simulated ? 'printMock' : 'printSending', { n: copies });
    $('result-print-msg').textContent = msg;
  }
  function enterResultStage(session, printRes, autoSec) {
    stopStepTimer();
    clearShots();
    st.lastSession = session || st.lastSession; setStage('RESULT');
    const hasMp4 = Boolean(st.lastSession && st.lastSession.mp4Url);
    const hasGif = Boolean(st.lastSession && st.lastSession.gifUrl);
    $('tab-gif').classList.toggle('hidden', !(hasGif || hasMp4));
    $('tab-gif').textContent = I18n.t(hasMp4 ? 'tabLiveVideo' : 'tabGif');
    const extBtn = $('btn-extend-result');
    if (extBtn) extBtn.classList.toggle('hidden', st.cfg.featureResultExtend === false);
    $('tab-photo').classList.add('btn-primary'); $('tab-gif').classList.remove('btn-primary');
    $('result-photo').classList.remove('hidden');
    $('result-gif').classList.add('hidden');
    if ($('result-mp4')) $('result-mp4').classList.add('hidden');
    renderResult(st.lastSession || {}, printRes);
    if (st.autoTimer) clearInterval(st.autoTimer);
    st.autoSec = Math.max(0, Number(autoSec != null ? autoSec : 45));
    $('result-autolock').textContent = I18n.t('autoLock', { s: st.autoSec });
    st.autoTimer = setInterval(() => {
      if (isSetupModalOpen()) return;
      st.autoSec = Math.max(0, st.autoSec - 1);
      $('result-autolock').textContent = I18n.t('autoLock', { s: st.autoSec });
      if (st.autoSec <= 0) { clearInterval(st.autoTimer); st.autoTimer = null; fetchState(); }
    }, 1000);
  }
  function enterStandby() {
    st.runId += 1; st.isCapturing = false; st.isSubmitting = false; st.captureAutoPending = false;
    st.session = null; st.retakeUsed = false; st.demo = isDemoParam;
    clearAudioTimers();
    stopStepTimer();
    if (st.autoTimer) { clearInterval(st.autoTimer); st.autoTimer = null; }
    stopCamera(); clearShots();
    $('rules-modal').classList.add('hidden');
    $('cam-fallback').classList.add('hidden');
    $('cam-error-msg').textContent = I18n.t('camError');
    $('processing-overlay').classList.add('hidden'); $('countdown-box').classList.add('hidden');
    setStage('STANDBY');
  }
  function enterUnlocked(session) {
    const same = st.session && session && st.session.id === session.id;
    st.session = session || st.session;
    if (!same || st.stage === 'STANDBY' || st.stage === 'RESULT') {
      st.runId += 1; st.isCapturing = false; st.isSubmitting = false; st.retakeUsed = false;
      st.filterId = st.cfg.defaultFilter || 'natural';
      if (Sfx && st.cfg.soundEnabled !== false) Sfx.playUnlock();
      clearShots(); enterCaptureStage();
    }
  }
  function applyState(d) {
    if (!d) return;
    if (d.theme === 'darkroom' || d.theme === 'gallery' || d.theme === 'zine') document.documentElement.dataset.theme = d.theme;
    if (d.captureMode) st.captureMode = d.captureMode;
    Object.keys(st.cfg).forEach((k) => { if (d[k] !== undefined) st.cfg[k] = d[k]; });
    if (Sfx) Sfx.setEnabled(st.cfg.soundEnabled !== false);
    document.documentElement.dataset.anim = st.cfg.animationsEnabled === false ? 'off' : 'on';
    $('cam-video').style.transform = st.cfg.cameraMirror === false ? 'none' : 'scaleX(-1)';
    try { if (d.defaultLang && !localStorage.getItem('booth_lang')) I18n.setLang(d.defaultLang); } catch (_e) {}
    applyTranslations();
    if (d.shopName) { $('standby-shop').textContent = d.shopName; $('capture-shop-pill').textContent = d.shopName; }
    if (d.eventName) $('standby-event').textContent = d.eventName;
    if (d.lastCompletedSession) st.lastSession = d.lastCompletedSession;
    if (d.state === 'STANDBY') { if (st.stage !== 'STANDBY') enterStandby(); }
    else if (d.state === 'UNLOCKED' || d.state === 'CAPTURING') enterUnlocked(d.activeSession);
    else if (d.state === 'RESULT') {
      const nextSess = d.lastCompletedSession || d.activeSession;
      if (st.stage === 'RESULT' && st.lastSession && nextSess && st.lastSession.id === nextSess.id) {
        st.lastSession = nextSess;
        if (typeof d.remainingSeconds === 'number') {
          st.autoSec = Math.max(0, d.remainingSeconds);
          $('result-autolock').textContent = I18n.t('autoLock', { s: st.autoSec });
        }
      } else {
        enterResultStage(nextSess, null, d.remainingSeconds);
      }
    }
  }
  async function fetchState() { try { const r = await fetch('/api/state', { cache: 'no-store' }); if (r.ok) applyState(await r.json()); } catch (_e) {} }
  async function fetchFrames() {
    try {
      const r = await fetch('/api/frames?active=true', { cache: 'no-store' });
      if (r.ok) {
        const list = (await r.json()).frames || [];
        const validUrls = new Set(list.map((f) => frameUrl(f)).filter(Boolean));
        for (const k of st.frameCache.keys()) { if (!validUrls.has(k)) st.frameCache.delete(k); }
        st.frames = list;
        renderStandbyShowcase();
        if (st.stage === 'SELECT_FILTER') Studio.render();
      }
    } catch (_e) {}
  }
  function connectWs() {
    if (st.wsReconnectTimer) { clearTimeout(st.wsReconnectTimer); st.wsReconnectTimer = null; }
    if (st.ws) { st.ws.onclose = null; try { st.ws.close(); } catch (_e) {} st.ws = null; }
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws?role=kiosk');
    st.ws = ws;
    ws.onopen = () => { st.wsOk = true; $('conn-status').className = 'conn-status ok'; $('conn-text').textContent = I18n.t('wsConnected'); fetchState(); fetchFrames(); reportCameras(); };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (_e) { return; }
      const p = m.payload || m;
      if (m.type === 'STATE_SYNC') applyState(p);
      else if (m.type === 'UNLOCKED') enterUnlocked(p.session || p);
      else if (m.type === 'FORCE_RESET') enterStandby();
      else if (m.type === 'FRAMES_UPDATED') fetchFrames();
      else if (m.type === 'SETTINGS_UPDATED') {
        const prevCam = st.cfg.cameraDeviceId, prevQual = st.cfg.cameraQuality;
        applyState(p.settings || p);
        if (st.stage === 'SELECT_FILTER') Studio.render();
        if (st.stage === 'CAPTURE' && !st.isCapturing && !st.demo && $('booth-setup-modal').classList.contains('hidden') && (st.cfg.cameraDeviceId !== prevCam || st.cfg.cameraQuality !== prevQual)) {
          stopCamera(); startCamera();
        }
      }
    };
    ws.onclose = () => {
      if (st.ws === ws) st.ws = null;
      st.wsOk = false;
      $('conn-status').className = 'conn-status err';
      $('conn-text').textContent = I18n.t('wsConnecting');
      if (st.wsReconnectTimer) clearTimeout(st.wsReconnectTimer);
      st.wsReconnectTimer = setTimeout(() => { st.wsReconnectTimer = null; connectWs(); }, 2500);
    };
  }
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', () => {
      reportCameras();
      if (!$('booth-setup-modal').classList.contains('hidden')) refreshSetupCameras();
      if (st.stage === 'CAPTURE' && !st.stream && !st.demo) startCamera();
    });
  }

  let secretTaps = [];
  let pinBuffer = '';
  const setupDraft = {
    cameraDeviceId: '', cameraQuality: 'hd', cameraMirror: true,
    defaultFilter: 'natural', filterBrightness: 1.03, filterContrast: 1.0, filterSaturation: 1.06
  };
  const isSetupBusy = () => st.isCapturing || !$('processing-overlay').classList.contains('hidden');
  const isSetupModalOpen = () => !$('setup-pin-modal').classList.contains('hidden') || !$('booth-setup-modal').classList.contains('hidden');

  function renderPinDisplay() {
    const el = $('setup-pin-display');
    el.textContent = pinBuffer ? '●'.repeat(pinBuffer.length) : 'ใส่รหัส PIN';
    el.classList.toggle('is-empty', !pinBuffer);
    $('setup-pin-confirm').disabled = pinBuffer.length < 4;
  }
  function openSetupPinModal() {
    if (isSetupBusy() || isSetupModalOpen()) return;
    pinBuffer = '';
    $('setup-pin-err').classList.add('hidden');
    $('setup-pin-err').textContent = '';
    renderPinDisplay();
    $('setup-pin-modal').classList.remove('hidden');
  }
  function closeSetupPinModal() {
    pinBuffer = '';
    $('setup-pin-err').classList.add('hidden');
    $('setup-pin-modal').classList.add('hidden');
  }
  function onSecretTap() {
    if (isSetupBusy() || isSetupModalOpen()) return;
    const now = Date.now();
    secretTaps = secretTaps.filter((t) => now - t <= 2500);
    secretTaps.push(now);
    if (secretTaps.length >= 5) {
      secretTaps = [];
      openSetupPinModal();
    }
  }
  async function submitSetupPin() {
    if (pinBuffer.length < 4) return;
    const btn = $('setup-pin-confirm');
    btn.disabled = true;
    $('setup-pin-err').classList.add('hidden');
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pinBuffer })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.token) {
        $('setup-pin-err').textContent = data.error || 'รหัส PIN ไม่ถูกต้อง';
        $('setup-pin-err').classList.remove('hidden');
        if (Sfx) { Sfx.playError(); Sfx.pulsePop($('setup-pin-display'), 'fx-shake'); }
        pinBuffer = '';
        renderPinDisplay();
        return;
      }
      st.setupToken = data.token;
      closeSetupPinModal();
      openBoothSetupModal();
    } catch (_e) {
      $('setup-pin-err').textContent = 'เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ';
      $('setup-pin-err').classList.remove('hidden');
    } finally {
      btn.disabled = pinBuffer.length < 4;
    }
  }

  function stopSetupCamera() {
    if (st.setupDemoRaf) { cancelAnimationFrame(st.setupDemoRaf); st.setupDemoRaf = 0; }
    if (st.setupStream) { st.setupStream.getTracks().forEach((t) => t.stop()); st.setupStream = null; }
    $('setup-video').srcObject = null;
  }
  function setSetupStatus(msg, isErr) {
    const el = $('setup-status');
    el.textContent = msg || '';
    el.classList.toggle('err', Boolean(isErr));
  }
  function applySetupPreviewStyles() {
    const tf = setupDraft.cameraMirror ? 'scaleX(-1)' : 'none';
    const css = buildFilterCss(setupDraft.defaultFilter, setupDraft);
    $('setup-video').style.transform = tf;
    $('setup-video').style.filter = css;
    $('setup-demo-canvas').style.transform = tf;
    $('setup-demo-canvas').style.filter = css;
  }
  function setSetupSnapMode(on) {
    st.setupSnapMode = Boolean(on);
    const hasDemo = !st.setupStream;
    $('setup-snap-img').classList.toggle('hidden', !st.setupSnapMode);
    $('setup-video').classList.toggle('hidden', st.setupSnapMode || hasDemo);
    $('setup-demo-canvas').classList.toggle('hidden', st.setupSnapMode || !hasDemo);
    $('setup-test-snap').textContent = st.setupSnapMode ? 'กลับดูกล้องสด' : 'ถ่ายเทสต์ 1 ช็อต';
    if (!st.setupSnapMode) $('setup-snap-img').removeAttribute('src');
  }
  function renderSetupFilters() {
    const row = $('setup-filter-row');
    row.replaceChildren();
    FILTERS.forEach((f) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn' + (f.id === setupDraft.defaultFilter ? ' btn-primary' : '');
      b.textContent = I18n.t(f.key);
      b.onclick = () => {
        setupDraft.defaultFilter = f.id;
        renderSetupFilters();
        applySetupPreviewStyles();
      };
      row.appendChild(b);
    });
  }
  function renderSetupControls() {
    $('setup-cam-quality').value = setupDraft.cameraQuality || 'hd';
    $('setup-cam-mirror').checked = Boolean(setupDraft.cameraMirror);
    $('setup-brightness').value = String(setupDraft.filterBrightness);
    $('setup-contrast').value = String(setupDraft.filterContrast);
    $('setup-saturation').value = String(setupDraft.filterSaturation);
    $('setup-brightness-val').textContent = Number(setupDraft.filterBrightness).toFixed(2);
    $('setup-contrast-val').textContent = Number(setupDraft.filterContrast).toFixed(2);
    $('setup-saturation-val').textContent = Number(setupDraft.filterSaturation).toFixed(2);
    renderSetupFilters();
    applySetupPreviewStyles();
  }
  async function refreshSetupCameras() {
    const sel = $('setup-cam-device');
    let cams = [];
    if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        cams = devices
          .filter((d) => d.kind === 'videoinput' && d.deviceId)
          .map((d, i) => ({ deviceId: d.deviceId, label: d.label || ('Camera ' + (i + 1)) }));
      } catch (_e) {}
    }
    sel.replaceChildren();
    const defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = 'อัตโนมัติ (กล้องเริ่มต้น)';
    sel.appendChild(defOpt);
    cams.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c.deviceId;
      opt.textContent = c.label;
      sel.appendChild(opt);
    });
    if (setupDraft.cameraDeviceId && !cams.some((c) => c.deviceId === setupDraft.cameraDeviceId)) {
      const savedOpt = document.createElement('option');
      savedOpt.value = setupDraft.cameraDeviceId;
      savedOpt.textContent = setupDraft.cameraDeviceId + ' (ที่บันทึกไว้)';
      sel.appendChild(savedOpt);
    }
    sel.value = setupDraft.cameraDeviceId || '';
    reportCameras();
  }
  function showSetupDemo(metaLabel) {
    stopSetupCamera();
    const cv = $('setup-demo-canvas');
    drawDemoLoop(cv, (id) => { st.setupDemoRaf = id; });
    $('setup-cam-meta').textContent = metaLabel;
    setSetupSnapMode(false);
    applySetupPreviewStyles();
  }
  async function startSetupCamera() {
    const myGen = ++st.setupCamGen;
    stopSetupCamera();
    setSetupStatus('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const msg = describeCameraError(null);
      showSetupDemo('Demo • ' + msg);
      setSetupStatus(msg, true);
      return;
    }
    $('setup-cam-meta').textContent = 'กำลังเปิดกล้อง...';
    const [rw, rh] = CAM_RES[setupDraft.cameraQuality] || CAM_RES.hd;
    try {
      const stream = await acquireCameraStream(setupDraft.cameraDeviceId, setupDraft.cameraQuality);
      if (myGen !== st.setupCamGen || $('booth-setup-modal').classList.contains('hidden')) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      if (!isDemoParam) st.demo = false;
      st.setupStream = stream;
      const vid = $('setup-video');
      vid.srcObject = stream;
      vid.muted = true;
      vid.playsInline = true;
      const updateMeta = () => {
        const track = stream.getVideoTracks()[0];
        const lbl = (track && track.label) || 'Webcam';
        const res = vid.videoWidth && vid.videoHeight ? `${vid.videoWidth}×${vid.videoHeight}` : `${rw}×${rh}`;
        $('setup-cam-meta').textContent = `${res} • ${lbl}`;
      };
      vid.onloadedmetadata = updateMeta;
      await vid.play().catch(() => {});
      updateMeta();
      setSetupSnapMode(false);
      applySetupPreviewStyles();
      reportCameras();
      refreshSetupCameras();
    } catch (err) {
      const msg = describeCameraError(err);
      showSetupDemo('โหมดจำลอง • ' + msg);
      setSetupStatus(msg, true);
    }
  }
  function openBoothSetupModal() {
    if (st.stage === 'CAPTURE' && st.stream) stopCamera();
    setupDraft.cameraDeviceId = st.cfg.cameraDeviceId || '';
    setupDraft.cameraQuality = st.cfg.cameraQuality || 'hd';
    setupDraft.cameraMirror = st.cfg.cameraMirror !== false;
    setupDraft.defaultFilter = st.cfg.defaultFilter || 'natural';
    setupDraft.filterBrightness = Number(st.cfg.filterBrightness ?? 1.03);
    setupDraft.filterContrast = Number(st.cfg.filterContrast ?? 1.0);
    setupDraft.filterSaturation = Number(st.cfg.filterSaturation ?? 1.06);
    $('setup-guide-toggle').checked = true;
    $('setup-guide').classList.remove('hidden');
    setSetupStatus('');
    renderSetupControls();
    $('booth-setup-modal').classList.remove('hidden');
    refreshSetupCameras();
    startSetupCamera();
  }
  function closeBoothSetupModal() {
    stopSetupCamera();
    setSetupSnapMode(false);
    $('booth-setup-modal').classList.add('hidden');
    const tok = st.setupToken;
    st.setupToken = '';
    if (tok) {
      fetch('/api/admin/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + tok } }).catch(() => {});
    }
    if (st.stage === 'CAPTURE' && !st.isCapturing) startCamera();
  }
  function captureSetupTestSnap() {
    if (st.setupSnapMode) { setSetupSnapMode(false); return; }
    const useDemo = !st.setupStream;
    const src = useDemo ? $('setup-demo-canvas') : $('setup-video');
    const w = (useDemo ? src.width : src.videoWidth) || 1280;
    const h = (useDemo ? src.height : src.videoHeight) || 720;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    if (setupDraft.cameraMirror) { ctx.translate(w, 0); ctx.scale(-1, 1); }
    ctx.filter = buildFilterCss(setupDraft.defaultFilter, setupDraft);
    ctx.drawImage(src, 0, 0, w, h);
    $('setup-snap-img').src = cv.toDataURL('image/jpeg', 0.92);
    setSetupSnapMode(true);
  }
  async function saveBoothSetup() {
    if (!st.setupToken) { setSetupStatus('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่', true); return; }
    const btn = $('setup-save-btn');
    btn.disabled = true;
    setSetupStatus('กำลังบันทึก...');
    try {
      const res = await fetch('/api/admin/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + st.setupToken },
        body: JSON.stringify({
          cameraDeviceId: setupDraft.cameraDeviceId,
          cameraQuality: setupDraft.cameraQuality,
          cameraMirror: setupDraft.cameraMirror,
          defaultFilter: setupDraft.defaultFilter,
          filterBrightness: setupDraft.filterBrightness,
          filterContrast: setupDraft.filterContrast,
          filterSaturation: setupDraft.filterSaturation
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setSetupStatus(data.error || 'บันทึกไม่สำเร็จ', true);
        return;
      }
      if (data.settings) applyState(data.settings);
      if (Sfx) Sfx.playSparkle();
      setSetupStatus('✓ บันทึกแล้วและใช้งานทันที', false);
    } catch (_e) {
      setSetupStatus('เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ', true);
    } finally {
      btn.disabled = false;
    }
  }

  I18n.LANGS.forEach((l) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn lang-card';
    b.dataset.lang = l.code;
    const flagSvg = parseFlagSvg(I18n.FLAGS[l.code]);
    const labelSpan = document.createElement('span');
    labelSpan.textContent = l.label;
    const chk = document.createElement('span');
    chk.className = 'lang-check';
    chk.setAttribute('aria-hidden', 'true');
    chk.textContent = '✓';
    b.replaceChildren(...(flagSvg ? [flagSvg] : []), labelSpan, chk);
    b.onclick = () => {
      if (Sfx) { Sfx.unlock(); Sfx.playSparkle(); Sfx.spawnBurst(b, { glyphs: ['✦', '♥'], count: 6 }); }
      I18n.setLang(l.code); applyTranslations(); $('lang-modal').classList.add('hidden');
    };
    $('lang-grid').appendChild(b);
  });
  $('btn-lang').onclick = () => { if (Sfx) { Sfx.unlock(); Sfx.playTap(); } renderLangButtons(); $('lang-modal').classList.remove('hidden'); };
  $('btn-lang-close').onclick = () => { if (Sfx) Sfx.playTap(); $('lang-modal').classList.add('hidden'); };
  $('lang-modal').onclick = (e) => { if (e.target === $('lang-modal')) $('lang-modal').classList.add('hidden'); };
  $('standby-mascot')?.addEventListener('click', () => {
    const m = $('standby-mascot');
    if (Sfx) {
      Sfx.unlock();
      Sfx.playMascotGiggle();
      Sfx.spawnBurst(m, { glyphs: ['♥', '✦', '♪'], count: 8, spread: 78 });
    }
    m.classList.remove('mascot-happy');
    void m.offsetWidth;
    m.classList.add('mascot-happy');
    clearTimeout(m._happyTimer);
    m._happyTimer = setTimeout(() => m.classList.remove('mascot-happy'), 600);
  });
  $('secret-hotspot').addEventListener('click', onSecretTap);
  $('standby-shop').addEventListener('click', onSecretTap);
  $('setup-pin-keypad').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-key]');
    if (!btn) return;
    if (Sfx) { Sfx.unlock(); Sfx.playTap(); }
    const k = btn.dataset.key;
    if (k === 'clear') pinBuffer = '';
    else if (k === 'back') pinBuffer = pinBuffer.slice(0, -1);
    else if (/^\d$/.test(k) && pinBuffer.length < 12) pinBuffer += k;
    $('setup-pin-err').classList.add('hidden');
    renderPinDisplay();
  });
  $('setup-pin-cancel').onclick = closeSetupPinModal;
  $('setup-pin-modal').onclick = (e) => { if (e.target === $('setup-pin-modal')) closeSetupPinModal(); };
  $('setup-pin-confirm').onclick = submitSetupPin;
  $('setup-cam-device').onchange = (e) => { setupDraft.cameraDeviceId = e.target.value; startSetupCamera(); };
  $('setup-cam-refresh').onclick = () => { refreshSetupCameras(); if (!st.setupStream) startSetupCamera(); };
  $('setup-cam-quality').onchange = (e) => { setupDraft.cameraQuality = e.target.value; startSetupCamera(); };
  $('setup-cam-mirror').onchange = (e) => { setupDraft.cameraMirror = e.target.checked; applySetupPreviewStyles(); };
  $('setup-guide-toggle').onchange = (e) => { $('setup-guide').classList.toggle('hidden', !e.target.checked); };
  [
    ['setup-brightness', 'filterBrightness', 'setup-brightness-val'],
    ['setup-contrast', 'filterContrast', 'setup-contrast-val'],
    ['setup-saturation', 'filterSaturation', 'setup-saturation-val']
  ].forEach(([id, key, valId]) => {
    $(id).oninput = (e) => {
      const v = Number(e.target.value);
      setupDraft[key] = v;
      $(valId).textContent = v.toFixed(2);
      applySetupPreviewStyles();
    };
  });
  $('setup-color-reset').onclick = () => {
    setupDraft.filterBrightness = 1.03;
    setupDraft.filterContrast = 1.0;
    setupDraft.filterSaturation = 1.06;
    renderSetupControls();
  };
  $('setup-test-snap').onclick = captureSetupTestSnap;
  $('setup-save-btn').onclick = saveBoothSetup;
  $('setup-close-btn').onclick = closeBoothSetupModal;
  $('booth-setup-modal').onclick = (e) => { if (e.target === $('booth-setup-modal')) closeBoothSetupModal(); };

  $('btn-rules-ok').onclick = () => {
    if (Sfx) { Sfx.unlock(); Sfx.playStepForward(); Sfx.spawnBurst($('btn-rules-ok'), { glyphs: ['✦', '★'], count: 7 }); }
    else { unlockAudio(); tone(620, 0.04, 'sine', 0.08); }
    confirmRulesModal();
  };
  $('btn-retry-cam').onclick = () => { if (Sfx) Sfx.playTap(); st.demo = false; startCamera(); };
  $('btn-demo-cam').onclick = () => { if (Sfx) Sfx.playTap(); st.demo = true; startCamera(); };
  $('btn-start-shoot').onclick = () => { if (Sfx) { Sfx.unlock(); Sfx.playStepForward(); } runCaptureSequence(); };
  $('btn-retake').onclick = () => { if (Sfx) Sfx.playUnpop(); st.retakeUsed = true; clearShots(); enterCaptureStage({ skipRules: true }); };
  $('btn-confirm-complete').onclick = () => { if (Sfx) { Sfx.unlock(); Sfx.playStepForward(); } submitComplete(); };
  $('tab-photo').onclick = () => {
    if (Sfx) { Sfx.playTap(); Sfx.pulsePop($('result-photo')); }
    $('tab-photo').classList.add('btn-primary'); $('tab-gif').classList.remove('btn-primary');
    $('result-photo').classList.remove('hidden');
    $('result-gif').classList.add('hidden');
    if ($('result-mp4')) $('result-mp4').classList.add('hidden');
  };
  $('tab-gif').onclick = () => {
    const useMp4 = Boolean(st.lastSession && st.lastSession.mp4Url && $('result-mp4'));
    const target = useMp4 ? $('result-mp4') : $('result-gif');
    if (Sfx) { Sfx.playSparkle(); Sfx.pulsePop(target); }
    $('tab-gif').classList.add('btn-primary'); $('tab-photo').classList.remove('btn-primary');
    $('result-photo').classList.add('hidden');
    $('result-gif').classList.toggle('hidden', useMp4);
    if ($('result-mp4')) $('result-mp4').classList.toggle('hidden', !useMp4);
  };
  $('btn-extend-result')?.addEventListener('click', async () => {
    const id = (st.lastSession && st.lastSession.id) || (st.session && st.session.id);
    if (!id) return;
    if (Sfx) { Sfx.unlock(); Sfx.playSparkle(); Sfx.spawnBurst($('btn-extend-result'), { glyphs: ['✦', '+'], count: 6 }); }
    try {
      const r = await fetch('/api/sessions/' + encodeURIComponent(id) + '/extend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seconds: 30 }) });
      const data = await r.json().catch(() => ({}));
      if (r.ok && data.ok && typeof data.remainingSeconds === 'number') {
        st.autoSec = data.remainingSeconds;
        $('result-autolock').textContent = I18n.t('autoLock', { s: st.autoSec });
      }
    } catch (_e) {}
  });
  $('btn-finish').onclick = async () => {
    if (Sfx) { Sfx.unlock(); Sfx.playStepBack(); }
    const id = (st.lastSession && st.lastSession.id) || (st.session && st.session.id);
    if (id) try { await fetch('/api/sessions/' + encodeURIComponent(id) + '/finish', { method: 'POST' }); } catch (_e) {}
    enterStandby();
  };
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && e.key && e.key.toLowerCase() === 's' && !e.repeat) {
      e.preventDefault();
      if (!isSetupBusy() && !isSetupModalOpen()) openSetupPinModal();
      return;
    }
    if (!$('setup-pin-modal').classList.contains('hidden')) {
      if (e.key === 'Escape') { e.preventDefault(); closeSetupPinModal(); }
      else if (/^\d$/.test(e.key) && pinBuffer.length < 12) { e.preventDefault(); pinBuffer += e.key; $('setup-pin-err').classList.add('hidden'); renderPinDisplay(); }
      else if (e.key === 'Backspace') { e.preventDefault(); pinBuffer = pinBuffer.slice(0, -1); renderPinDisplay(); }
      else if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); submitSetupPin(); }
      return;
    }
    if (!$('booth-setup-modal').classList.contains('hidden')) {
      if (e.key === 'Escape') { e.preventDefault(); closeBoothSetupModal(); }
      return;
    }
    if (!$('lang-modal').classList.contains('hidden')) {
      if (e.key === 'Escape') { e.preventDefault(); $('lang-modal').classList.add('hidden'); }
      return;
    }
    if (!$('rules-modal').classList.contains('hidden')) {
      if (e.code === 'Space' || e.key === ' ' || e.key === 'Enter') e.preventDefault();
      return;
    }
    if ((e.code !== 'Space' && e.key !== ' ' && e.key !== 'Enter') || e.repeat) return;
    const now = Date.now(); if (now - st.lastKey < 350) return; st.lastKey = now;
    if (st.stage === 'STANDBY') { e.preventDefault(); return; }
    if (st.stage === 'CAPTURE' && !st.isCapturing) { e.preventDefault(); runCaptureSequence(); }
    else if (st.stage === 'RESULT') { e.preventDefault(); $('btn-finish').click(); }
  });
  setInterval(() => {
    if (st.session && st.session.id && !st.isSubmitting && (st.stage === 'CAPTURE' || st.stage === 'SELECT_FILTER')) {
      fetch('/api/sessions/' + encodeURIComponent(st.session.id) + '/heartbeat', { method: 'POST' }).catch(() => {});
    }
  }, 30000);
  applyTranslations(); fetchState(); fetchFrames(); connectWs();
})();