(function () {
  'use strict';
  const I18n = window.BoothI18n;
  const isDemoParam = new URLSearchParams(location.search).get('demo') === '1';
  const LAYOUT_SLOTS = {
    '4-grid': [
      { s: 0, x: 60, y: 172, w: 542, h: 660 }, { s: 1, x: 638, y: 172, w: 542, h: 660 },
      { s: 2, x: 60, y: 868, w: 542, h: 660 }, { s: 3, x: 638, y: 868, w: 542, h: 660 }
    ],
    'dual-strip': [
      { s: 0, x: 40, y: 96, w: 540, h: 344 }, { s: 1, x: 40, y: 464, w: 540, h: 344 },
      { s: 2, x: 40, y: 832, w: 540, h: 344 }, { s: 3, x: 40, y: 1200, w: 540, h: 344 },
      { s: 0, x: 660, y: 96, w: 540, h: 344 }, { s: 1, x: 660, y: 464, w: 540, h: 344 },
      { s: 2, x: 660, y: 832, w: 540, h: 344 }, { s: 3, x: 660, y: 1200, w: 540, h: 344 }
    ]
  };
  const FILTERS = [
    { id: 'natural', key: 'filterNatural', css: 'brightness(1.03) saturate(1.06)' },
    { id: 'soft-glow', key: 'filterSoftGlow', css: 'brightness(1.09) contrast(0.94) saturate(1.06)' },
    { id: 'zine-bw', key: 'filterZineBw', css: 'grayscale(1) contrast(1.45) brightness(0.96)' },
    { id: 'vintage', key: 'filterVintage', css: 'sepia(0.32) contrast(1.06) brightness(1.03) saturate(0.82)' }
  ];
  const $ = (id) => document.getElementById(id);
  const stages = { STANDBY: $('stage-standby'), CAPTURE: $('stage-capture'), SELECT_FILTER: $('stage-studio'), RESULT: $('stage-result') };
  const st = {
    stage: 'STANDBY', session: null, lastSession: null, frames: [], frameId: null, filterId: 'natural',
    captureMode: '6-pick-4', shots: [], picked: [0, 1, 2, 3], activeSlot: 0, retakeUsed: false,
    isCapturing: false, runId: 0, demo: isDemoParam, stream: null, demoRaf: 0, ws: null, wsOk: false,
    autoTimer: null, autoSec: 45, frameCache: new Map(), lastKey: 0,
    cfg: {
      standbyHeadline: '', defaultLang: 'th', animationsEnabled: true, countdownSeconds: 3, shotDelayMs: 750,
      cameraQuality: 'hd', cameraDeviceId: '', cameraMirror: true, soundEnabled: true, flashEnabled: true, allowRetake: true,
      defaultFilter: 'natural', filterBrightness: 1.03, filterContrast: 1.0, filterSaturation: 1.06, gifEnabled: true, stampDate: true
    }
  };
  const CAM_RES = { sd: [960, 540], hd: [1280, 720], fhd: [1920, 1080] };

  let actx = null;
  function unlockAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!actx) try { actx = new AC(); } catch (_e) { return null; }
    if (actx.state === 'suspended') actx.resume().catch(() => {});
    return actx;
  }
  function tone(freq, dur, type, vol) {
    if (!st.cfg.soundEnabled) return;
    const c = unlockAudio();
    if (!c) return;
    const o = c.createOscillator(), g = c.createGain(), now = c.currentTime;
    o.type = type || 'triangle'; o.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.001, now); g.gain.exponentialRampToValueAtTime(vol || 0.2, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    o.connect(g); g.connect(c.destination); o.start(now); o.stop(now + dur + 0.02);
  }
  const playShutter = () => { if (!st.cfg.soundEnabled) return; tone(1200, 0.05, 'square', 0.16); setTimeout(() => tone(420, 0.05, 'sine', 0.12), 40); };
  const playChime = () => { if (st.cfg.soundEnabled) [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => tone(f, 0.25, 'triangle', 0.16), i * 80)); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const frameUrl = (f) => (f && (f.url || (f.filename ? '/media/frames/' + encodeURIComponent(f.filename) : ''))) || '';
  const curFrame = () => st.frames.find((f) => f.id === st.frameId) || st.frames[0] || null;
  const curFilter = () => FILTERS.find((f) => f.id === st.filterId) || FILTERS[0];
  const buildFilterCss = () => {
    const b = st.cfg.filterBrightness ?? 1.03, c = st.cfg.filterContrast ?? 1.0, s = st.cfg.filterSaturation ?? 1.06;
    if (st.filterId === 'soft-glow') return `brightness(${(b * 1.06).toFixed(2)}) contrast(${(0.95 * c).toFixed(2)}) saturate(${s})`;
    if (st.filterId === 'zine-bw') return `grayscale(1) brightness(${b}) contrast(${(1.45 * c).toFixed(2)})`;
    if (st.filterId === 'vintage') return `sepia(0.32) brightness(${b}) contrast(${(1.06 * c).toFixed(2)}) saturate(${(s * 0.77).toFixed(2)})`;
    return `brightness(${b}) contrast(${c}) saturate(${s})`;
  };
  const copiesText = (c) => (Number(c) <= 0 ? I18n.t('copiesDigital') : I18n.t('copiesPrint', { n: c }));

  function applyTranslations() {
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = I18n.t(el.getAttribute('data-i18n')); });
    if (st.cfg.standbyHeadline) { const sb = document.querySelector('.status-banner [data-i18n="standbyTitle"]'); if (sb) sb.textContent = st.cfg.standbyHeadline; }
    const info = I18n.getLangInfo();
    $('lang-flag').innerHTML = I18n.FLAGS[info.code] || '';
    $('lang-code').textContent = info.short;
    $('conn-text').textContent = I18n.t(st.wsOk ? 'wsConnected' : 'wsConnecting');
    if (st.session) {
      const ct = copiesText(st.session.copies);
      $('capture-copies-pill').textContent = ct; $('studio-copies-pill').textContent = ct;
    }
    if (st.stage === 'SELECT_FILTER') renderStudio();
    if (st.stage === 'RESULT' && st.lastSession) renderResult(st.lastSession);
  }
  function setStage(name) {
    st.stage = name;
    Object.keys(stages).forEach((k) => stages[k].classList.toggle('active', k === name));
    $('btn-lang').classList.toggle('hidden', name === 'CAPTURE' || name === 'RESULT');
  }
  function renderStandbyShowcase() {
    const box = $('standby-showcase');
    const items = st.frames.slice(0, 3);
    if (!items.length) {
      box.innerHTML = '<div class="polaroid p1 checkerboard"></div>';
      return;
    }
    box.innerHTML = '';
    items.forEach((f, idx) => {
      const card = document.createElement('div');
      card.className = 'polaroid p' + idx + ' checkerboard';
      card.innerHTML = '<img alt="">';
      card.querySelector('img').src = frameUrl(f);
      box.appendChild(card);
    });
  }
  function clearShots() {
    st.shots.forEach((s) => { try { URL.revokeObjectURL(s.url); } catch (_e) {} });
    st.shots = []; st.picked = [0, 1, 2, 3];
    $('capture-strip').innerHTML = ''; $('capture-strip').classList.add('hidden');
  }
  function stopCamera() {
    if (st.demoRaf) { cancelAnimationFrame(st.demoRaf); st.demoRaf = 0; }
    if (st.stream) { st.stream.getTracks().forEach((t) => t.stop()); st.stream = null; }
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
  async function startCamera() {
    if (st.demo) {
      $('cam-fallback').classList.add('hidden'); $('cam-video').classList.add('hidden');
      const cv = $('demo-canvas'), ctx = cv.getContext('2d'), t0 = performance.now();
      cv.classList.remove('hidden');
      if (st.demoRaf) cancelAnimationFrame(st.demoRaf);
      const draw = (now) => {
        const t = (now - t0) / 1000, w = cv.width, h = cv.height, dx = Math.sin(t) * 20;
        ctx.fillStyle = '#24242b'; ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#383844'; ctx.beginPath(); ctx.arc(w / 2 + dx, h * 0.45, 130, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#f5f5f4'; ctx.beginPath(); ctx.arc(w / 2 + dx, h * 0.43, 88, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#111'; ctx.beginPath();
        ctx.arc(w / 2 - 28 + dx, h * 0.41, 9, 0, Math.PI * 2); ctx.arc(w / 2 + 28 + dx, h * 0.41, 9, 0, Math.PI * 2); ctx.fill();
        ctx.lineWidth = 6; ctx.strokeStyle = '#111'; ctx.beginPath(); ctx.arc(w / 2 + dx, h * 0.44, 34, 0.2 * Math.PI, 0.8 * Math.PI); ctx.stroke();
        st.demoRaf = requestAnimationFrame(draw);
      };
      st.demoRaf = requestAnimationFrame(draw);
      return;
    }
    if (st.stream) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { $('cam-fallback').classList.remove('hidden'); return; }
    try {
      const [rw, rh] = CAM_RES[st.cfg.cameraQuality] || CAM_RES.hd;
      const fallbackConstraints = { video: { width: { ideal: rw }, height: { ideal: rh }, facingMode: 'user' }, audio: false };
      let stream;
      if (st.cfg.cameraDeviceId) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: st.cfg.cameraDeviceId }, width: { ideal: rw }, height: { ideal: rh } }, audio: false });
        } catch (_devErr) {
          stream = await navigator.mediaDevices.getUserMedia(fallbackConstraints);
        }
      } else {
        stream = await navigator.mediaDevices.getUserMedia(fallbackConstraints);
      }
      if (st.stage === 'STANDBY') { stream.getTracks().forEach((t) => t.stop()); return; }
      st.stream = stream; $('cam-video').srcObject = stream;
      $('cam-video').style.transform = st.cfg.cameraMirror === false ? 'none' : 'scaleX(-1)';
      $('cam-video').classList.remove('hidden'); $('demo-canvas').classList.add('hidden'); $('cam-fallback').classList.add('hidden');
      await $('cam-video').play().catch(() => {});
      reportCameras();
    } catch (_e) { $('cam-fallback').classList.remove('hidden'); }
  }
  function enterCaptureStage() {
    const total = st.captureMode === '4-direct' ? 4 : 6;
    $('capture-shot-pill').textContent = I18n.t('shotProgress', { n: 1, total });
    $('capture-copies-pill').textContent = copiesText(st.session && st.session.copies);
    $('cam-start-bar').classList.remove('hidden'); $('countdown-box').classList.add('hidden');
    setStage('CAPTURE'); startCamera();
  }
  function snapShot() {
    return new Promise((resolve, reject) => {
      const src = st.demo ? $('demo-canvas') : $('cam-video');
      const w = (st.demo ? src.width : src.videoWidth) || 1280, h = (st.demo ? src.height : src.videoHeight) || 720;
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const ctx = cv.getContext('2d');
      if (st.cfg.cameraMirror !== false) { ctx.translate(w, 0); ctx.scale(-1, 1); }
      ctx.drawImage(src, 0, 0, w, h);
      cv.toBlob((blob) => {
        if (!blob) return reject(new Error('Capture failed'));
        const url = URL.createObjectURL(blob), img = new Image();
        img.onload = () => resolve({ blob, url, img }); img.onerror = () => resolve({ blob, url, img: null }); img.src = url;
      }, 'image/jpeg', 0.92);
    });
  }
  async function runCaptureSequence() {
    if (st.stage !== 'CAPTURE' || st.isCapturing || !st.session || (!st.demo && !st.stream)) return;
    unlockAudio();
    const runId = ++st.runId; st.isCapturing = true; clearShots();
    $('cam-start-bar').classList.add('hidden'); $('capture-strip').classList.remove('hidden');
    try {
      await fetch('/api/sessions/' + encodeURIComponent(st.session.id) + '/capturing', { method: 'POST' });
      const total = st.captureMode === '4-direct' ? 4 : 6;
      for (let i = 0; i < total; i++) {
        if (st.runId !== runId) return;
        $('capture-shot-pill').textContent = I18n.t('shotProgress', { n: i + 1, total });
        $('countdown-shot').textContent = I18n.t('shotProgress', { n: i + 1, total });
        const hintEl = document.querySelector('.countdown-hint');
        if (hintEl) hintEl.textContent = I18n.t('pose' + ((i % 6) + 1));
        $('countdown-box').classList.remove('hidden');
        const cdMax = Math.max(2, Math.min(5, Number(st.cfg.countdownSeconds) || 3));
        for (let c = cdMax; c >= 1; c--) {
          if (st.runId !== runId) return;
          const numEl = $('countdown-num'); numEl.textContent = String(c);
          numEl.style.animation = 'none'; void numEl.offsetWidth; numEl.style.animation = '';
          tone(c === 1 ? 880 : 580, 0.12, 'triangle', 0.22); await sleep(1000);
        }
        if (st.runId !== runId) return;
        $('countdown-box').classList.add('hidden'); playShutter();
        if (st.cfg.flashEnabled !== false) { $('cam-flash').classList.remove('on'); void $('cam-flash').offsetWidth; $('cam-flash').classList.add('on'); }
        const shot = await snapShot();
        if (st.runId !== runId) { URL.revokeObjectURL(shot.url); return; }
        st.shots.push(shot);
        const thumb = document.createElement('img'); thumb.src = shot.url; $('capture-strip').appendChild(thumb);
        await sleep(Math.max(300, Number(st.cfg.shotDelayMs) || 750));
      }
      if (st.runId !== runId) return;
      st.isCapturing = false; st.picked = [0, 1, 2, 3]; st.activeSlot = 0; stopCamera(); enterStudioStage();
    } catch (_e) {
      if (st.runId !== runId) return;
      st.isCapturing = false; $('cam-start-bar').classList.remove('hidden');
    }
  }
  function loadFrameImg(url) {
    if (!url) return Promise.resolve(null);
    if (st.frameCache.has(url)) return Promise.resolve(st.frameCache.get(url));
    return new Promise((r) => { const i = new Image(); i.onload = () => { st.frameCache.set(url, i); r(i); }; i.onerror = () => r(null); i.src = url; });
  }
  async function drawStudioCanvas() {
    const cv = $('studio-canvas'), ctx = cv.getContext('2d'), scale = cv.width / 1240;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
    const frame = curFrame(), slots = LAYOUT_SLOTS[frame && frame.layout === 'dual-strip' ? 'dual-strip' : '4-grid'], fCss = buildFilterCss();
    slots.forEach((slot) => {
      const idx = st.picked[slot.s], shot = idx != null ? st.shots[idx] : null;
      const dx = slot.x * scale, dy = slot.y * scale, dw = slot.w * scale, dh = slot.h * scale;
      if (!shot || !shot.img) { ctx.fillStyle = '#d4d4d8'; ctx.fillRect(dx, dy, dw, dh); return; }
      const iw = shot.img.naturalWidth || shot.img.width, ih = shot.img.naturalHeight || shot.img.height, rS = iw / ih, rD = dw / dh;
      let sx = 0, sy = 0, sw = iw, sh = ih;
      if (rS > rD) { sw = ih * rD; sx = (iw - sw) / 2; } else { sh = iw / rD; sy = (ih - sh) / 2; }
      ctx.save(); ctx.filter = fCss; ctx.drawImage(shot.img, sx, sy, sw, sh, dx, dy, dw, dh); ctx.restore();
    });
    const fi = await loadFrameImg(frameUrl(frame));
    if (fi) ctx.drawImage(fi, 0, 0, cv.width, cv.height);
    if (st.cfg.stampDate !== false) {
      const now = new Date();
      const label = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
      const fs = Math.max(8, Math.round(22 * scale));
      ctx.save();
      ctx.globalAlpha = 0.82;
      ctx.font = `bold ${fs}px Consolas, "Courier New", monospace`;
      ctx.textAlign = 'right';
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(1.5, 4 * scale);
      ctx.strokeStyle = '#ffffff';
      ctx.fillStyle = '#2c2420';
      ctx.strokeText(label, 1186 * scale, 1720 * scale);
      ctx.fillText(label, 1186 * scale, 1720 * scale);
      ctx.restore();
    }
  }
  function renderStudio() {
    if (!st.frames.some((f) => f.id === st.frameId) && st.frames[0]) st.frameId = st.frames[0].id;
    $('studio-copies-pill').textContent = copiesText(st.session && st.session.copies);
    const fpr = $('frame-picker-row'); fpr.innerHTML = '';
    if (!st.frames.length) fpr.innerHTML = '<span class="bar-sub">' + I18n.t('noFrames') + '</span>';
    st.frames.forEach((f) => {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'fp-card' + (f.id === st.frameId ? ' selected' : '');
      btn.innerHTML = '<div class="fp-thumb"><img alt=""></div><span class="fp-name"></span>';
      btn.querySelector('img').src = frameUrl(f);
      btn.querySelector('.fp-name').textContent = f.name || 'Frame';
      btn.onclick = () => { unlockAudio(); tone(560, 0.04, 'sine', 0.08); st.frameId = f.id; renderStudio(); };
      fpr.appendChild(btn);
    });
    const isPick6 = st.captureMode !== '4-direct' && st.shots.length > 4;
    $('pick-section').classList.toggle('hidden', !isPick6);
    $('studio-hint').textContent = isPick6 ? I18n.t('pickSlotHint') : '';
    $('btn-retake').classList.toggle('hidden', !(st.captureMode === '4-direct' && st.cfg.allowRetake !== false && !st.retakeUsed));
    $('studio-error').classList.add('hidden');
    if (isPick6) {
      const sb = $('slot-bar'); sb.innerHTML = '';
      for (let sIdx = 0; sIdx < 4; sIdx += 1) {
        const sBtn = document.createElement('button');
        sBtn.type = 'button'; sBtn.className = 'btn slot-pill' + (st.activeSlot === sIdx ? ' active' : '');
        sBtn.textContent = I18n.t('slotLabel', { n: sIdx + 1 });
        sBtn.onclick = () => { unlockAudio(); tone(540, 0.04, 'sine', 0.07); st.activeSlot = sIdx; renderStudio(); };
        sb.appendChild(sBtn);
      }
      const pg = $('pick-grid'); pg.innerHTML = '';
      st.shots.forEach((s, idx) => {
        const pos = st.picked.indexOf(idx), btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'pick-item' + (pos >= 0 ? ' picked' : '');
        btn.innerHTML = '<img alt="">' + (pos >= 0 ? '<span class="pick-badge">' + (pos + 1) + '</span>' : '');
        btn.querySelector('img').src = s.url;
        btn.onclick = () => {
          unlockAudio(); tone(620, 0.04, 'sine', 0.08);
          const cur = st.picked.indexOf(idx);
          if (cur >= 0) st.activeSlot = cur;
          else {
            st.picked[st.activeSlot] = idx;
            st.activeSlot = (st.activeSlot + 1) % 4;
          }
          renderStudio();
        };
        pg.appendChild(btn);
      });
    }
    const fr = $('filter-row'); fr.innerHTML = '';
    FILTERS.forEach((f) => {
      const b = document.createElement('button'); b.type = 'button';
      b.className = 'btn filter-btn' + (f.id === st.filterId ? ' selected' : '');
      b.textContent = I18n.t(f.key);
      b.onclick = () => { unlockAudio(); tone(600, 0.04, 'sine', 0.08); st.filterId = f.id; renderStudio(); };
      fr.appendChild(b);
    });
    $('btn-confirm-complete').disabled = st.picked.some((v) => v === null || !st.shots[v]);
    drawStudioCanvas();
  }
  function enterStudioStage() { setStage('SELECT_FILTER'); renderStudio(); }

  async function submitComplete() {
    if (!st.session || st.picked.some((v) => v === null || !st.shots[v])) return;
    const frame = curFrame();
    $('processing-overlay').classList.remove('hidden'); $('studio-error').classList.add('hidden');
    const fd = new FormData();
    st.picked.forEach((idx, i) => fd.append('photos', st.shots[idx].blob, 'shot-' + (i + 1) + '.jpg'));
    if (frame) { fd.append('frameId', frame.id); fd.append('layout', frame.layout); }
    fd.append('filter', st.filterId);
    try {
      const res = await fetch('/api/sessions/' + encodeURIComponent(st.session.id) + '/complete', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'Upload error');
      $('processing-overlay').classList.add('hidden');
      st.lastSession = data.session; playChime();
      enterResultStage(data.session, data.printResult, data.autoLockSeconds);
    } catch (err) {
      $('processing-overlay').classList.add('hidden');
      $('studio-error').textContent = err.message; $('studio-error').classList.remove('hidden');
    }
  }
  function renderResult(s, printRes) {
    $('result-photo').src = s.photoUrl || ''; $('result-gif').src = s.gifUrl || '';
    $('result-qr').src = s.qrDataUrl || ''; $('result-url').textContent = s.downloadUrl || '';
    const hasWifi = Boolean(s.wifiQrDataUrl && s.wifiSsid);
    $('wifi-qr-card').classList.toggle('hidden', !hasWifi);
    $('result-dl-step').classList.toggle('hidden', !hasWifi);
    if (hasWifi) { $('result-wifi-qr').src = s.wifiQrDataUrl; $('result-wifi-label').textContent = I18n.t('wifiStep1', { ssid: s.wifiSsid }); }
    const copies = Number(s.copiesRequested != null ? s.copiesRequested : (s.printCount || 0));
    let msg = I18n.t('printDigital');
    if (printRes && printRes.failed) msg = I18n.t('printFailed');
    else if (copies > 0) msg = I18n.t(printRes && printRes.simulated ? 'printMock' : 'printSending', { n: copies });
    $('result-print-msg').textContent = msg;
  }
  function enterResultStage(session, printRes, autoSec) {
    st.lastSession = session || st.lastSession; setStage('RESULT');
    const hasGif = Boolean(st.lastSession && st.lastSession.gifUrl);
    $('tab-gif').classList.toggle('hidden', !hasGif);
    $('tab-photo').classList.add('btn-primary'); $('tab-gif').classList.remove('btn-primary');
    $('result-photo').classList.remove('hidden'); $('result-gif').classList.add('hidden');
    renderResult(st.lastSession || {}, printRes);
    if (st.autoTimer) clearInterval(st.autoTimer);
    st.autoSec = Math.max(0, Number(autoSec != null ? autoSec : 45));
    $('result-autolock').textContent = I18n.t('autoLock', { s: st.autoSec });
    st.autoTimer = setInterval(() => {
      st.autoSec = Math.max(0, st.autoSec - 1);
      $('result-autolock').textContent = I18n.t('autoLock', { s: st.autoSec });
      if (st.autoSec <= 0) { clearInterval(st.autoTimer); st.autoTimer = null; fetchState(); }
    }, 1000);
  }
  function enterStandby() {
    st.runId += 1; st.isCapturing = false; st.session = null; st.retakeUsed = false;
    if (st.autoTimer) { clearInterval(st.autoTimer); st.autoTimer = null; }
    stopCamera(); clearShots();
    $('processing-overlay').classList.add('hidden'); $('countdown-box').classList.add('hidden');
    setStage('STANDBY');
  }
  function enterUnlocked(session) {
    const same = st.session && session && st.session.id === session.id;
    st.session = session || st.session;
    if (!same || st.stage === 'STANDBY' || st.stage === 'RESULT') {
      st.runId += 1; st.isCapturing = false; st.retakeUsed = false; st.filterId = st.cfg.defaultFilter || 'natural';
      clearShots(); enterCaptureStage();
    }
  }
  function applyState(d) {
    if (!d) return;
    if (d.theme === 'darkroom' || d.theme === 'gallery' || d.theme === 'zine') document.documentElement.dataset.theme = d.theme;
    if (d.captureMode) st.captureMode = d.captureMode;
    Object.keys(st.cfg).forEach((k) => { if (d[k] !== undefined) st.cfg[k] = d[k]; });
    document.documentElement.dataset.anim = st.cfg.animationsEnabled === false ? 'off' : 'on';
    $('cam-video').style.transform = st.cfg.cameraMirror === false ? 'none' : 'scaleX(-1)';
    if (d.defaultLang && !localStorage.getItem('booth_lang')) I18n.setLang(d.defaultLang);
    applyTranslations();
    if (d.shopName) { $('standby-shop').textContent = d.shopName; $('capture-shop-pill').textContent = d.shopName; }
    if (d.eventName) $('standby-event').textContent = d.eventName;
    if (d.lastCompletedSession) st.lastSession = d.lastCompletedSession;
    if (d.state === 'STANDBY') { if (st.stage !== 'STANDBY') enterStandby(); }
    else if (d.state === 'UNLOCKED' || d.state === 'CAPTURING') enterUnlocked(d.activeSession);
    else if (d.state === 'RESULT') enterResultStage(d.lastCompletedSession || d.activeSession, null, d.remainingSeconds);
  }
  async function fetchState() { try { const r = await fetch('/api/state', { cache: 'no-store' }); if (r.ok) applyState(await r.json()); } catch (_e) {} }
  async function fetchFrames() {
    try {
      const r = await fetch('/api/frames?active=true', { cache: 'no-store' });
      if (r.ok) { st.frames = (await r.json()).frames || []; renderStandbyShowcase(); if (st.stage === 'SELECT_FILTER') renderStudio(); }
    } catch (_e) {}
  }
  function connectWs() {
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
        if (st.stage === 'SELECT_FILTER') renderStudio();
        if (st.stage === 'CAPTURE' && !st.isCapturing && !st.demo && (st.cfg.cameraDeviceId !== prevCam || st.cfg.cameraQuality !== prevQual)) {
          stopCamera(); startCamera();
        }
      }
    };
    ws.onclose = () => { if (st.ws === ws) st.ws = null; st.wsOk = false; $('conn-status').className = 'conn-status err'; $('conn-text').textContent = I18n.t('wsConnecting'); setTimeout(connectWs, 2500); };
  }
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', reportCameras);
  }

  I18n.LANGS.forEach((l) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn lang-card';
    b.innerHTML = I18n.FLAGS[l.code] + '<span>' + l.label + '</span>';
    b.onclick = () => { I18n.setLang(l.code); applyTranslations(); $('lang-modal').classList.add('hidden'); };
    $('lang-grid').appendChild(b);
  });
  $('btn-lang').onclick = () => $('lang-modal').classList.remove('hidden');
  $('btn-lang-close').onclick = () => $('lang-modal').classList.add('hidden');
  $('lang-modal').onclick = (e) => { if (e.target === $('lang-modal')) $('lang-modal').classList.add('hidden'); };
  $('btn-demo-cam').onclick = () => { st.demo = true; startCamera(); };
  $('btn-start-shoot').onclick = runCaptureSequence;
  $('btn-retake').onclick = () => { st.retakeUsed = true; clearShots(); enterCaptureStage(); };
  $('btn-confirm-complete').onclick = submitComplete;
  $('tab-photo').onclick = () => { $('tab-photo').classList.add('btn-primary'); $('tab-gif').classList.remove('btn-primary'); $('result-photo').classList.remove('hidden'); $('result-gif').classList.add('hidden'); };
  $('tab-gif').onclick = () => { $('tab-gif').classList.add('btn-primary'); $('tab-photo').classList.remove('btn-primary'); $('result-gif').classList.remove('hidden'); $('result-photo').classList.add('hidden'); };
  $('btn-finish').onclick = async () => {
    const id = (st.lastSession && st.lastSession.id) || (st.session && st.session.id);
    if (id) try { await fetch('/api/sessions/' + encodeURIComponent(id) + '/finish', { method: 'POST' }); } catch (_e) {}
    enterStandby();
  };
  window.addEventListener('keydown', (e) => {
    if ((e.code !== 'Space' && e.key !== ' ' && e.key !== 'Enter') || e.repeat) return;
    const now = Date.now(); if (now - st.lastKey < 350) return; st.lastKey = now;
    if (st.stage === 'STANDBY') { e.preventDefault(); return; }
    if (st.stage === 'CAPTURE' && !st.isCapturing) { e.preventDefault(); runCaptureSequence(); }
    else if (st.stage === 'RESULT') { e.preventDefault(); $('btn-finish').click(); }
  });
  setInterval(() => {
    if (st.session && st.session.id && (st.stage === 'CAPTURE' || st.stage === 'SELECT_FILTER')) {
      fetch('/api/sessions/' + encodeURIComponent(st.session.id) + '/heartbeat', { method: 'POST' }).catch(() => {});
    }
  }, 30000);
  applyTranslations(); fetchState(); fetchFrames(); connectWs();
})();