(() => {
  'use strict';

  const TOKEN_KEY = 'bk_admin_token';
  const MODE_KEY = 'bk_admin_mode';
  const POS_MODE_KEY = 'bk_pos_mode';
  const ADMIN_SOUND_KEY = 'bk_admin_sound';
  const Sfx = window.BoothSfx;
  const GALLERY_PAGE_SIZE = 24;
  const PAYMENT_LABELS = { cash: ['เงินสด', 'pay-cash'], transfer: ['โอน', 'pay-transfer'], free: ['ฟรี', 'pay-free'] };
  const PAYMENT_HINT_LABELS = { cash: 'เงินสด', transfer: 'โอน QR', free: 'ฟรี / โปรฯ' };
  const STATES = {
    STANDBY: ['พร้อมถ่าย (ล็อกอยู่)', ''], UNLOCKED: ['ปลดล็อกแล้ว', 'p-ok'],
    CAPTURING: ['กำลังถ่าย', 'p-warn'], PROCESSING: ['กำลังประมวลผล', 'p-warn'], RESULT: ['กำลังแสดงผลลัพธ์', 'p-ok'],
  };
  const JOB_TYPES = { session: 'ถ่ายปกติ', reprint: 'พิมพ์ซ้ำ', calibration: 'ทดสอบ A6' };
  const JOB_STATUS = { sent: ['สำเร็จ', 'p-ok'], mock: ['ทดสอบ', 'p-warn'], failed: ['ล้มเหลว', 'p-err'] };
  const LAYOUTS = { '1-poster': 'โปสเตอร์ 1 ช่อง', '2-grid': 'โปสการ์ด 2 ช่อง', '4-grid': '4 ช่อง A6', 'dual-strip': 'สตริปคู่ 2x6', '6-grid': '6 ช่อง A6' };
  const FILTERS = { natural: 'ธรรมชาติ', 'soft-glow': 'เกาหลีละมุน', 'zine-bw': 'ขาวดำ Zine', vintage: 'ฟิล์มวินเทจ' };
  const LAYOUT_SLOTS = {
    '1-poster': [{ x: 90, y: 180, w: 1060, h: 1320 }],
    '2-grid': [{ x: 90, y: 180, w: 1060, h: 640 }, { x: 90, y: 860, w: 1060, h: 640 }],
    '4-grid': [{ x: 60, y: 172, w: 542, h: 660 }, { x: 638, y: 172, w: 542, h: 660 }, { x: 60, y: 868, w: 542, h: 660 }, { x: 638, y: 868, w: 542, h: 660 }],
    'dual-strip': [0, 1, 2, 3].flatMap((i) => [{ x: 40, y: 96 + i * 368, w: 540, h: 344 }, { x: 660, y: 96 + i * 368, w: 540, h: 344 }]),
    '6-grid': [{ x: 60, y: 172, w: 542, h: 432 }, { x: 638, y: 172, w: 542, h: 432 }, { x: 60, y: 634, w: 542, h: 432 }, { x: 638, y: 634, w: 542, h: 432 }, { x: 60, y: 1096, w: 542, h: 432 }, { x: 638, y: 1096, w: 542, h: 432 }]
  };
  const CFG_TEXT = ['shopName', 'eventName', 'standbyHeadline', 'boothName', 'hostIp', 'wifiSsid', 'wifiPassword', 'theme', 'defaultLang', 'captureMode', 'cameraQuality', 'cameraDeviceId', 'defaultFilter', 'boothRulesText', 'promptPayId', 'socialHandle', 'socialHashtag'];
  const CFG_NUM = ['countdownSeconds', 'shotDelayMs', 'gifDelayMs', 'gifWidth', 'defaultCopies', 'rulesTimeoutSeconds', 'captureReadySeconds', 'studioPickSeconds', 'studioDecorateSeconds', 'autoLockSeconds', 'idleTimeoutSeconds', 'port', 'price1Copy', 'price2Copies', 'priceDigital', 'costPerPrint', 'filterBrightness', 'filterContrast', 'filterSaturation', 'autoPruneDays'];
  const CFG_BOOL = ['animationsEnabled', 'cameraMirror', 'soundEnabled', 'flashEnabled', 'allowRetake', 'gifEnabled', 'stampDate', 'lowRamMode', 'featureSingleRetake', 'featureStudioStickers', 'featureMp4Video', 'featureFrameBuilder', 'featurePromptPayQr', 'featureResultExtend'];

  const safeSessionGet = (k) => { try { return sessionStorage.getItem(k) || ''; } catch { return ''; } };
  const safeSessionSet = (k, v) => { try { sessionStorage.setItem(k, v); } catch {} };
  const safeSessionRemove = (k) => { try { sessionStorage.removeItem(k); } catch {} };

  const S = {
    token: safeSessionGet(TOKEN_KEY), state: 'STANDBY', activeSession: null, remaining: 0,
    kioskCount: 0, copies: 1, paymentMethod: 'cash', posCompact: false, anRange: '7d', cfg: {}, health: null, shifts: [], currentShift: null, lanUrl: '', sessions: [], sessionsTotal: 0, sessionsHasMore: false, sessionsLoading: false, sessionsPaginated: false,
    frames: [], jobs: [], printers: [], cameras: [], peers: [], selfPeer: null, settingsDirty: false,
    ws: null, wsRetry: 0, wsTimer: null, pingTimer: null, cdTimer: null, modalSid: null, confirmCb: null, previewUrl: null,
  };

  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '-' : d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ' น.'; };
  const defaultPrice = (c) => {
    const n = Math.max(0, Math.round(Number(c) || 0));
    const p1 = Number(S.cfg.price1Copy ?? 100);
    const p2 = Number(S.cfg.price2Copies ?? 150);
    const pd = Number(S.cfg.priceDigital ?? 60);
    if (n === 0) return pd;
    if (n === 1) return p1;
    if (n === 2) return p2;
    const extra = Math.max(0, (p2 - p1) || Math.round(p1 / 2));
    return p2 + (n - 2) * extra;
  };

  function toast(msg, kind = '') {
    const el = document.createElement('div'); el.className = `toast ${kind}`; el.textContent = msg;
    $('toast-box').appendChild(el); setTimeout(() => el.remove(), 3200);
    if (kind === 'err' && Sfx) Sfx.playError();
  }

  async function api(url, opts = {}) {
    if (!S.token && url.startsWith('/api/admin/') && !url.includes('/api/admin/login')) {
      throw new Error('กรุณาเข้าสู่ระบบผู้ดูแล');
    }
    const headers = new Headers(opts.headers || {});
    if (S.token) headers.set('Authorization', `Bearer ${S.token}`);
    if (opts.body && !(opts.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !url.includes('/api/admin/login') && !url.includes('/api/admin/pin')) {
      logout(opts.silentAuth ? '' : 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
      throw new Error(data.error || 'กรุณาเข้าสู่ระบบผู้ดูแล');
    }
    if (!res.ok || data.ok === false) throw new Error(data.error || `เกิดข้อผิดพลาด (${res.status})`);
    return data;
  }

  function applyState(p) {
    if (!p) return;
    if (p.state) S.state = p.state;
    if ('activeSession' in p) S.activeSession = p.activeSession;
    else if ('session' in p) S.activeSession = p.session;
    if (typeof p.remainingSeconds === 'number') S.remaining = p.remainingSeconds;
    if (typeof p.kioskCount === 'number') S.kioskCount = p.kioskCount;
    if (p.lanUrl) S.lanUrl = `${p.lanUrl.replace(/\/$/, '')}/admin`;
    [...CFG_TEXT, ...CFG_NUM, ...CFG_BOOL, 'printMode', 'printerName', 'receiptWidthMm', 'boothId', 'pairingCode', 'paperRemaining', 'paperLowThreshold', 'diskWarnMB'].forEach((k) => { if (p[k] !== undefined) S.cfg[k] = p[k]; });
    if (S.health) {
      if (p.paperRemaining !== undefined) S.health.paperRemaining = Number(p.paperRemaining) || 0;
      if (p.paperLowThreshold !== undefined) S.health.paperLowThreshold = Number(p.paperLowThreshold) || 0;
      S.health.paperLow = (S.health.paperRemaining || 0) <= (S.health.paperLowThreshold || 0);
      renderHealth(S.health);
    }
    if (S.cfg.shopName) $('shop-title').textContent = S.cfg.shopName;
    if (S.cfg.eventName) $('event-sub').textContent = ` • ${S.cfg.eventName}`;
    renderStatus(); renderSettings();
    clearInterval(S.cdTimer);
    if (S.state === 'RESULT' && S.remaining > 0) S.cdTimer = setInterval(() => (--S.remaining > 0 ? renderStatus() : clearInterval(S.cdTimer)), 1000);
  }

  function applyAdminSound(enabled) {
    const on = enabled !== false;
    if (Sfx) Sfx.setEnabled(on);
    try { localStorage.setItem(ADMIN_SOUND_KEY, on ? '1' : '0'); } catch {}
    const btn = $('admin-sound-btn');
    if (btn) {
      btn.setAttribute('aria-pressed', String(on));
      btn.title = on ? 'ปิดเสียงเอฟเฟกต์' : 'เปิดเสียงเอฟเฟกต์';
    }
  }
  function applyAdminMode(mode) {
    const next = mode === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.adminMode = next;
    try { localStorage.setItem(MODE_KEY, next); } catch {}
    const lbl = $('admin-mode-label');
    if (lbl) lbl.textContent = next === 'dark' ? 'โหมดสว่าง' : 'โหมดมืด';
    const btn = $('admin-mode-btn');
    if (btn) btn.title = next === 'dark' ? 'สลับเป็นโหมดสว่าง' : 'สลับเป็นโหมดมืด';
  }

  function applyPosMode(enabled) {
    const on = Boolean(enabled);
    S.posCompact = on;
    document.body.classList.toggle('pos-compact', on);
    try { localStorage.setItem(POS_MODE_KEY, on ? '1' : '0'); } catch {}
    const btn = $('pos-mode-btn');
    if (btn) {
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }

  function renderPaymentSelector() {
    document.querySelectorAll('[data-pay]').forEach((b) => {
      const on = b.dataset.pay === S.paymentMethod;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function setPaymentMethod(pm, { syncPrice = true } = {}) {
    S.paymentMethod = ['cash', 'transfer', 'free'].includes(pm) ? pm : 'cash';
    renderPaymentSelector();
    if (syncPrice) {
      if (S.paymentMethod === 'free') {
        $('unlock-price').value = '0';
      } else if ($('unlock-price').value === '' || Number($('unlock-price').value) === 0) {
        $('unlock-price').value = String(defaultPrice(S.copies));
      }
    }
    renderStatus();
  }

  function syncPaymentFromPrice(rawVal) {
    if (rawVal === '') { renderStatus(); return; }
    const n = Number(rawVal);
    if (!Number.isFinite(n)) { renderStatus(); return; }
    if (n === 0) setPaymentMethod('free', { syncPrice: false });
    else if (n > 0 && S.paymentMethod === 'free') setPaymentMethod('cash', { syncPrice: false });
    else renderStatus();
  }

  function selectCopies(copies) {
    S.copies = Math.max(0, Math.min(10, Math.round(Number(copies) || 0)));
    document.querySelectorAll('[data-copies]').forEach((x) => x.classList.toggle('active', Number(x.dataset.copies) === S.copies));
    const valEl = $('copy-count-val');
    if (valEl) valEl.textContent = S.copies === 0 ? 'ดิจิทัล' : `${S.copies} ใบ`;
    if ($('copy-minus-btn')) $('copy-minus-btn').disabled = S.copies <= 0;
    if ($('copy-plus-btn')) $('copy-plus-btn').disabled = S.copies >= 10;
    const price = defaultPrice(S.copies);
    $('unlock-price').value = String(price);
    if (price === 0) setPaymentMethod('free', { syncPrice: false });
    else if (S.paymentMethod === 'free') setPaymentMethod('cash', { syncPrice: false });
    else renderStatus();
  }

  function renderStatus() {
    const [label, cls] = STATES[S.state] || STATES.STANDBY;
    $('state-pill').className = `pill ${cls}`;
    $('state-text').textContent = S.state === 'RESULT' && S.remaining > 0 ? `${label} (${S.remaining} วิ)` : label;
    const online = S.kioskCount > 0;
    $('kiosk-pill').className = `pill ${online ? 'p-ok' : 'p-err'}`;
    $('kiosk-text').textContent = online ? `เชื่อมต่อตู้แล้ว (${S.kioskCount})` : 'ยังไม่พบหน้าจอตู้';
    $('lan-text').textContent = S.lanUrl ? S.lanUrl.replace(/^https?:\/\//, '') : 'LAN';
    $('copy-price-1').textContent = `${defaultPrice(1)}฿`;
    $('copy-price-2').textContent = `${defaultPrice(2)}฿`;
    $('copy-price-0').textContent = `${defaultPrice(0)}฿`;
    if ($('copy-count-val')) $('copy-count-val').textContent = S.copies === 0 ? 'ดิจิทัล' : `${S.copies} ใบ`;
    const ppBtn = $('show-promptpay-btn');
    if (ppBtn) {
      const canPp = Boolean(S.cfg.featurePromptPayQr && String(S.cfg.promptPayId || '').trim());
      ppBtn.classList.toggle('hidden', !canPp);
    }
    const standby = S.state === 'STANDBY';
    $('unlock-btn').disabled = !standby;
    if (standby) {
      $('active-badge').classList.add('hidden');
      const payLabel = PAYMENT_HINT_LABELS[S.paymentMethod] || 'เงินสด';
      $('unlock-hint').textContent = `พร้อมปลดล็อก (${S.copies === 0 ? 'ไฟล์ดิจิทัล' : `พิมพ์ ${S.copies} ใบ`} • ${$('unlock-price').value || defaultPrice(S.copies)}฿ • ${payLabel})`;
    } else {
      const c = S.activeSession?.copies;
      $('active-badge').textContent = typeof c === 'number' ? (c === 0 ? 'ดิจิทัล' : `พิมพ์ ${c} ใบ`) : label;
      $('active-badge').classList.remove('hidden');
      $('unlock-hint').textContent = `ตู้กำลังอยู่ในสถานะ "${label}"`;
    }
  }

  function renderCameras() {
    const sel = $('s-cameraDeviceId');
    if (!sel) return;
    const savedId = S.cfg.cameraDeviceId || '';
    const opts = ['<option value="">อัตโนมัติ (กล้องเริ่มต้นของตู้)</option>'].concat(
      S.cameras.map((c) => `<option value="${esc(c.deviceId)}">${esc(c.label || c.deviceId)}</option>`)
    );
    if (savedId && !S.cameras.some((c) => c.deviceId === savedId)) {
      opts.push(`<option value="${esc(savedId)}">${esc(savedId)} (ที่ตั้งค่าไว้ • ยังไม่พบออนไลน์)</option>`);
    }
    sel.innerHTML = opts.join('');
    sel.value = savedId;
    const hint = $('camera-list-hint');
    if (hint) {
      hint.textContent = S.cameras.length
        ? `พบกล้องจากตู้ ${S.cameras.length} ตัว (เลือกแล้วกดบันทึกการตั้งค่าทั้งหมด)`
        : (S.kioskCount > 0 ? 'ยังไม่ได้รับรายชื่อกล้องจากตู้ ลองกด "รีเฟรชกล้อง"' : 'ระบบจะแสดงรายชื่อกล้องเมื่อเปิดหน้าจอตู้ (Kiosk)');
    }
  }

  function renderSettings(opts = {}) {
    const force = Boolean(opts && opts.force);
    const shouldSkip = (el) => !el || (!force && (document.activeElement === el || S.settingsDirty));
    CFG_TEXT.forEach((k) => { const el = $(`s-${k}`); if (!shouldSkip(el) && S.cfg[k] !== undefined) el.value = S.cfg[k]; });
    CFG_NUM.forEach((k) => { const el = $(`s-${k}`); if (!shouldSkip(el) && S.cfg[k] !== undefined) el.value = String(S.cfg[k]); });
    CFG_BOOL.forEach((k) => { const el = $(`s-${k}`); if (!shouldSkip(el) && S.cfg[k] !== undefined) el.checked = Boolean(S.cfg[k]); });
    ['filterBrightness', 'filterContrast', 'filterSaturation'].forEach((k) => {
      const inp = $(`s-${k}`);
      const v = $(`v-${k}`);
      if (v && !shouldSkip(inp) && S.cfg[k] !== undefined) v.textContent = Number(S.cfg[k]).toFixed(2);
    });
    if (S.cfg.boothId || S.cfg.pairingCode) $('self-booth-meta').textContent = `${S.cfg.boothId || '-'} • รหัส: ${S.cfg.pairingCode || '-'}`;
    $('mode-mock').classList.toggle('active', S.cfg.printMode !== 'live');
    $('mode-live').classList.toggle('active', S.cfg.printMode === 'live');
    const rw = Number(S.cfg.receiptWidthMm) === 58 ? 58 : 80;
    $('receipt-w-58')?.classList.toggle('active', rw === 58);
    $('receipt-w-80')?.classList.toggle('active', rw === 80);
    if ($('printer-select').options.length) $('printer-select').value = S.cfg.printerName || '';
    if ($('frame-builder-panel')) $('frame-builder-panel').classList.toggle('hidden', S.cfg.featureFrameBuilder === false);
    if ($('settings-dirty-pill')) $('settings-dirty-pill').classList.toggle('hidden', !S.settingsDirty);
    renderCameras();
  }

  function renderGallery() {
    const shown = S.sessions.length;
    const total = Math.max(shown, S.sessionsTotal || shown);
    $('gallery-count').textContent = (S.sessionsHasMore || shown < total)
      ? `แสดง ${shown} / ${total} รายการ`
      : `${total} รายการ`;
    $('reprint-latest-btn').disabled = shown === 0;
    const slipLatestBtn = $('print-latest-slip-btn');
    if (slipLatestBtn) slipLatestBtn.disabled = shown === 0;
    $('gallery-grid').innerHTML = shown ? S.sessions.map((s) => `
      <article class="g-card">
        <button type="button" class="g-thumb" data-act="view" data-id="${esc(s.id)}"><img src="${esc(s.thumbUrl || s.photoUrl || '')}" alt="รูปถ่าย" loading="lazy" /></button>
        <div class="g-body">
          <div class="row-gap" style="justify-content:space-between;font-size:.78rem"><strong>${esc(fmtTime(s.createdAt))}</strong><span class="muted">${s.printCount > 0 ? `พิมพ์ ${s.printCount} ใบ` : 'ดิจิทัล'}</span></div>
          <div class="muted sm">${esc(LAYOUTS[s.layout] || s.layout)} • ${esc(FILTERS[s.filter] || s.filter)}</div>
          <div class="grid-2"><button type="button" class="btn btn-sm" data-act="view" data-id="${esc(s.id)}">ดูภาพ</button><button type="button" class="btn btn-sm btn-primary" data-act="reprint" data-id="${esc(s.id)}">พิมพ์ซ้ำ</button></div>
        </div>
      </article>`).join('') : '<p class="muted center">ยังไม่มีประวัติรอบถ่าย</p>';
    const footer = $('gallery-footer');
    const btn = $('gallery-load-more');
    if (footer && btn) {
      footer.classList.toggle('hidden', !S.sessionsHasMore);
      btn.disabled = S.sessionsLoading;
      btn.textContent = S.sessionsLoading ? 'กำลังโหลด...' : 'โหลดเพิ่ม';
    }
  }

  function switchTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((x) => {
      const on = x.dataset.tab === tabName;
      x.classList.toggle('active', on);
      x.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${tabName}`));
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (tabName === 'analytics') {
      refreshAnalytics().catch(() => {});
      refreshShifts().catch(() => {});
    }
  }

  function renderHealth(h) {
    if (!h) return;
    S.health = { ...h };
    const rem = Math.max(0, Number(h.paperRemaining) || 0);
    const lowThresh = Math.max(0, Number(h.paperLowThreshold) || 20);
    const remEl = $('paper-remaining-val');
    if (remEl) remEl.textContent = String(rem);
    const thrInp = $('paper-threshold-inp');
    if (thrInp && document.activeElement !== thrInp) thrInp.value = String(lowThresh);
    const pill = $('paper-status-pill');
    if (pill) {
      pill.textContent = `${rem} แผ่น`;
      pill.className = `pill tnum ${rem === 0 ? 'p-err' : h.paperLow ? 'p-warn' : 'p-ok'}`;
    }
    const bar = $('paper-bar-fill');
    if (bar) {
      const pct = Math.max(0, Math.min(100, Math.round((rem / Math.max(100, rem, lowThresh * 4)) * 100)));
      bar.style.width = `${pct}%`;
      bar.className = `paper-meter-fill${rem === 0 ? ' is-empty' : h.paperLow ? ' is-low' : ''}`;
    }
    const diskPill = $('disk-free-pill');
    if (diskPill) {
      if (typeof h.freeDiskMB === 'number') {
        diskPill.textContent = `ว่าง ${h.freeDiskMB >= 1024 ? `${(h.freeDiskMB / 1024).toFixed(1)} GB` : `${h.freeDiskMB} MB`}`;
        diskPill.className = `pill tnum ${h.diskLow ? 'p-err' : 'p-ok'}`;
      } else {
        diskPill.classList.add('hidden');
      }
    }
    const ramPill = $('ram-status-pill');
    if (ramPill && h.rssMB && h.totalRamMB) {
      ramPill.textContent = `RAM ${h.rssMB} / ${h.totalRamMB} MB`;
      ramPill.classList.remove('hidden');
    }
    const ffPill = $('ffmpeg-status-pill');
    if (ffPill) {
      ffPill.textContent = h.ffmpegAvailable ? 'พร้อมใช้งาน' : 'ยังไม่ได้ติดตั้ง (ใช้ GIF แทน)';
    }
    const box = $('ops-alerts');
    if (!box) return;
    const alerts = [];
    if (h.isDefaultPin) alerts.push({ msg: 'ยังใช้รหัส PIN ค่าเริ่มต้น (1234) — แนะนำเปลี่ยนรหัสก่อนเปิดหน้าร้าน', tab: 'settings', btn: 'เปลี่ยน PIN' });
    if (rem === 0) alerts.push({ msg: 'กระดาษพิมพ์ A6 เหลือ 0 แผ่น — เติมกระดาษแล้วกดอัปเดตตัวนับ', tab: 'printer', btn: 'เติมกระดาษ', err: true });
    else if (h.paperLow) alerts.push({ msg: `กระดาษพิมพ์เหลือน้อย (${rem} แผ่น <= ${lowThresh}) — เตรียมม้วนสำรอง`, tab: 'printer', btn: 'จัดการกระดาษ' });
    if (h.diskLow) alerts.push({ msg: `พื้นที่ดิสก์เหลือน้อย (${h.freeDiskMB} MB) — แนะนำล้างรูปเก่า`, tab: 'settings', btn: 'ล้างพื้นที่', err: true });

    if (!alerts.length) {
      box.replaceChildren();
      box.classList.add('hidden');
      return;
    }
    const nodes = alerts.map((a) => {
      const row = document.createElement('div');
      row.className = `ops-alert-row${a.err ? ' is-err' : ''}`;
      const span = document.createElement('span');
      span.className = 'ops-alert-msg';
      span.textContent = a.msg;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm';
      btn.dataset.jumpTab = a.tab;
      btn.textContent = a.btn;
      row.replaceChildren(span, btn);
      return row;
    });
    box.replaceChildren(...nodes);
    box.classList.remove('hidden');
  }

  function renderDashboard(d) {
    if (!d) return;
    $('st-today-s').textContent = d.today?.sessionsCount ?? 0; $('st-today-p').textContent = d.today?.printsCount ?? 0;
    $('ctrl-today-s').textContent = d.today?.sessionsCount ?? 0;
    $('ctrl-today-rev').textContent = `${d.today?.revenue ?? 0}฿`;
    $('ctrl-today-profit').textContent = `${d.today?.profit ?? 0}฿`;
    $('st-total-s').textContent = `สะสมทั้งหมด ${d.totals?.sessionsCount ?? 0} รอบ`;
    $('st-total-p').textContent = `สะสมทั้งหมด ${d.totals?.printsCount ?? 0} ใบ`;
    if (d.network?.adminUrl) S.lanUrl = d.network.adminUrl;
    if (d.settings) applyState(d.settings);
    if (d.health) renderHealth(d.health);
    if (Array.isArray(d.kioskCameras)) { S.cameras = d.kioskCameras; renderCameras(); }
    if (!S.sessionsPaginated && Array.isArray(d.sessions)) {
      S.sessions = d.sessions.slice(0, GALLERY_PAGE_SIZE);
      S.sessionsTotal = typeof d.sessionsTotal === 'number' ? d.sessionsTotal : d.sessions.length;
      S.sessionsHasMore = S.sessions.length < S.sessionsTotal;
      renderGallery();
    }
    renderStatus();
  }

  function renderAnalytics(d) {
    if (!d) return;
    const sum = d.summary || {};
    $('an-profit').textContent = `${sum.profit || 0}฿`;
    $('an-rev').textContent = `${sum.revenue || 0}฿`;
    $('an-cost').textContent = `${sum.cost || 0}฿`;
    $('an-sess').textContent = `${sum.sessionsCount || 0}`;
    $('an-prints').textContent = `พิมพ์ ${sum.printsCount || 0} ใบ • เฉลี่ย ${sum.avgRevenue || 0}฿`;
    const series = d.series || [], maxRev = Math.max(1, ...series.map((x) => x.revenue || 0));
    $('an-chart').innerHTML = series.length ? series.map((b) => `
      <div class="bar-col" title="${esc(b.key)}: ${b.revenue}฿ (กำไร ${b.profit}฿)">
        <span class="bar-val">${b.revenue}฿</span>
        <div class="bar-track"><div class="bar-fill" style="height:${Math.max(4, Math.round((b.revenue / maxRev) * 100))}%"></div></div>
        <span class="bar-lbl">${esc(b.label)}</span>
      </div>`).join('') : '<p class="muted center" style="width:100%">ยังไม่มีข้อมูลในช่วงเวลานี้</p>';
    const renderBars = (el, items, labelFn) => {
      const top = Math.max(1, ...(items || []).map((x) => x.count));
      el.innerHTML = items?.length ? items.map((x) => `<div class="hbar-row"><div class="hbar-head"><span>${esc(labelFn(x))}</span><span>${x.count} รอบ</span></div><div class="hbar-track"><div class="hbar-fill" style="width:${Math.round((x.count / top) * 100)}%"></div></div></div>`).join('') : '<p class="muted sm">ยังไม่มีข้อมูล</p>';
    };
    renderBars($('an-frames'), d.topFrames, (x) => x.name);
    renderBars($('an-filters'), d.topFilters, (x) => FILTERS[x.id] || x.id);
    const bp = d.byPayment || sum.byPayment || {};
    const payBreakEl = $('an-pay-breakdown');
    if (payBreakEl) {
      const items = [
        ['cash', 'เงินสด', 'pay-cash', true],
        ['transfer', 'โอน QR', 'pay-transfer', true],
        ['free', 'ฟรี / โปรฯ', 'pay-free', false],
      ];
      payBreakEl.innerHTML = items.map(([key, title, cls, showRev]) => {
        const stat = bp[key] || { count: 0, revenue: 0 };
        const count = Number(stat.count) || 0;
        const rev = Number(stat.revenue) || 0;
        return `<span class="pill pay-pill ${cls}">${esc(title)} ${count} รอบ${showRev ? ` (${rev}฿)` : ''}</span>`;
      }).join('');
    }
    const rows = d.rows || [];
    $('an-table').innerHTML = rows.length ? rows.map((r) => {
      const pm = ['cash', 'transfer', 'free'].includes(r.paymentMethod) ? r.paymentMethod : (Number(r.revenue) === 0 ? 'free' : 'cash');
      const [payLbl, payCls] = PAYMENT_LABELS[pm] || PAYMENT_LABELS.cash;
      return `<tr><td>${esc(r.date)} ${esc(fmtTime(r.createdAt))}</td><td>${esc(r.frameName || r.layout)}</td><td><span class="pill pay-pill ${esc(payCls)}">${esc(payLbl)}</span></td><td>${r.printCount}</td><td>${r.revenue}฿</td><td>${r.cost}฿</td><td><strong>${r.profit}฿</strong></td></tr>`;
    }).join('') : '<tr><td colspan="7" class="center muted">ยังไม่มีรายการ</td></tr>';
  }

  function renderPeers(d) {
    if (!d) return;
    S.peers = d.peers || []; S.selfPeer = d.self || null;
    if (S.selfPeer) $('self-booth-meta').textContent = `${S.selfPeer.boothId} • รหัส: ${S.selfPeer.pairingCode}`;
    const c = d.combinedToday || {};
    $('peers-combined').textContent = `รวมทุกตู้วันนี้ (${1 + S.peers.length} ตู้): ${c.sessionsCount || 0} รอบ • รายรับ ${c.revenue || 0}฿ • กำไร ${c.profit || 0}฿`;
    $('peers-control-card').classList.toggle('hidden', S.peers.length === 0);
    $('peers-control-list').innerHTML = S.peers.map((p) => `<div class="list-card">
      <div class="list-info"><div class="list-title">${esc(p.boothName || p.url)} <span class="pill ${p.online ? 'p-ok' : 'p-err'}">${p.online ? esc(p.state || 'ออนไลน์') : 'ออฟไลน์'}</span></div>
      <div class="muted sm">${p.online ? `วันนี้ ${p.today?.sessionsCount || 0} รอบ • ${p.today?.revenue || 0}฿` : esc(p.error || 'เชื่อมต่อไม่ได้')}</div></div>
      <div class="row-gap"><button type="button" class="btn btn-sm btn-primary" data-act="peer-unlock" data-id="${esc(p.id)}" ${!p.online || p.state !== 'STANDBY' ? 'disabled' : ''}>ปลดล็อก</button><button type="button" class="btn btn-sm btn-danger" data-act="peer-reset" data-id="${esc(p.id)}" ${!p.online ? 'disabled' : ''}>รีเซ็ต</button></div>
    </div>`).join('');
    $('peers-list').innerHTML = S.peers.length ? S.peers.map((p) => `<div class="list-card">
      <div class="list-info"><div class="list-title">${esc(p.boothName)} <span class="pill ${p.online ? 'p-ok' : 'p-err'}">${p.online ? 'ออนไลน์' : 'ออฟไลน์'}</span></div><div class="muted sm">${esc(p.url)} • ${esc(p.boothId || '-')}</div></div>
      <button type="button" class="btn btn-sm btn-danger" data-act="del-peer" data-id="${esc(p.id)}" data-name="${esc(p.boothName)}">ยกเลิก</button>
    </div>`).join('') : '<p class="muted sm">ยังไม่มีตู้ที่จับคู่ (พร้อมต่อเพิ่มเมื่อมีเครื่องที่ 2)</p>';
  }

  function renderPrinters() {
    const sel = $('printer-select');
    const opts = ['<option value="">เครื่องพิมพ์หลักของระบบ (Default)</option>'].concat(S.printers.map((p) => `<option value="${esc(p.name)}">${esc(p.name + (p.isDefault ? ' (ค่าเริ่มต้น)' : ''))}</option>`));
    if (S.cfg.printerName && !S.printers.some((p) => p.name === S.cfg.printerName)) opts.push(`<option value="${esc(S.cfg.printerName)}">${esc(S.cfg.printerName)} (ที่ตั้งค่าไว้)</option>`);
    sel.innerHTML = opts.join(''); sel.value = S.cfg.printerName || '';
  }

  function renderJobs() {
    $('jobs-list').innerHTML = S.jobs.length ? S.jobs.map((j) => {
      const [stLabel, stCls] = JOB_STATUS[j.status] || ['ไม่ทราบ', ''];
      return `<div class="list-card"><div class="list-info">
        <div class="list-title">${esc(JOB_TYPES[j.type] || j.type)} • ${j.copies || 1} ใบ <span class="pill ${stCls}">${esc(stLabel)}</span></div>
        <div class="muted sm">${esc(fmtTime(j.createdAt))} • ${esc(j.printerName || 'Default')}${j.sessionId ? ` • ${esc(j.sessionId)}` : ''}</div>
        ${j.error ? `<div class="sm job-err">${esc(j.error)}</div>` : ''}
      </div><button type="button" class="btn btn-sm" data-act="retry-job" data-id="${esc(j.id)}">พิมพ์ใหม่</button></div>`;
    }).join('') : '<p class="muted center">ยังไม่มีประวัติการพิมพ์</p>';
  }

  function renderFrames() {
    $('frames-count').textContent = `${S.frames.length} กรอบ`;
    $('frames-list').innerHTML = S.frames.length ? S.frames.map((f, idx) => {
      const active = f.active !== false, url = f.url || `/media/frames/${encodeURIComponent(f.filename)}`;
      return `<div class="list-card" style="opacity:${active ? 1 : 0.6}">
        <div class="frame-thumb checkerboard"><img src="${esc(url)}" alt="${esc(f.name)}" loading="lazy" /></div>
        <div class="list-info"><div class="list-title">${esc(f.name)}</div>
          <div class="muted sm">${esc(LAYOUTS[f.layout] || f.layout)}${f.isStarter ? ' • กรอบเริ่มต้น' : ''}</div>
          <div class="row-gap mt-sm" style="flex-wrap:wrap">
            <button type="button" class="btn btn-sm ${active ? 'p-ok' : ''}" data-act="toggle-frame" data-id="${esc(f.id)}" data-next="${!active}">${active ? 'เปิดใช้งานอยู่' : 'ปิดใช้งาน'}</button>
            <button type="button" class="btn btn-sm" data-act="move-frame" data-dir="-1" data-id="${esc(f.id)}" ${idx === 0 ? 'disabled' : ''} title="เลื่อนขึ้น">↑</button>
            <button type="button" class="btn btn-sm" data-act="move-frame" data-dir="1" data-id="${esc(f.id)}" ${idx === S.frames.length - 1 ? 'disabled' : ''} title="เลื่อนลง">↓</button>
            <button type="button" class="btn btn-sm" data-act="rename-frame" data-id="${esc(f.id)}" data-name="${esc(f.name)}">แก้ชื่อ</button>
            <button type="button" class="btn btn-sm btn-danger" data-act="del-frame" data-id="${esc(f.id)}" data-name="${esc(f.name)}">ลบ</button>
          </div>
        </div></div>`;
    }).join('') : '<p class="muted center">ยังไม่มีกรอบรูปในระบบ</p>';
  }

  const refreshJobs = () => api('/api/admin/print-jobs').then((r) => { S.jobs = r.jobs || []; renderJobs(); });
  const refreshFrames = () => api('/api/admin/frames').then((r) => { S.frames = r.frames || []; renderFrames(); });
  const refreshStorage = () => api('/api/admin/storage').then((r) => { $('storage-pill').textContent = `${r.sessionsCount} รอบ • ${r.totalMB} MB`; });
  const refreshAnalytics = () => api(`/api/admin/analytics?range=${encodeURIComponent(S.anRange)}`).then(renderAnalytics);
  const refreshShifts = () => api('/api/admin/shifts').then((r) => {
    S.currentShift = r.current || null;
    S.shifts = r.shifts || [];
    renderShifts();
  });
  const refreshPeers = () => api('/api/admin/peers').then(renderPeers);
  const refreshCameras = () => api('/api/admin/cameras').then((r) => { S.cameras = Array.isArray(r.cameras) ? r.cameras : []; renderCameras(); });

  const fmtDateTime = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString('th-TH', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  };

  function buildThermalRow(leftText, rightText, bold = false) {
    const row = document.createElement('div');
    row.className = 'th-row';
    const l = document.createElement('span');
    l.textContent = leftText;
    const r = document.createElement(bold ? 'strong' : 'span');
    r.textContent = rightText;
    row.replaceChildren(l, r);
    return row;
  }

  function printThermalSessionSlip(s) {
    const root = $('thermal-print-root');
    if (!root || !s) return toast('ไม่พบข้อมูลรอบถ่ายสำหรับพิมพ์สลิป', 'err');
    root.dataset.width = Number(S.cfg.receiptWidthMm) === 58 ? '58' : '80';
    const nodes = [];
    const shop = document.createElement('div');
    shop.className = 'th-center th-title';
    shop.textContent = S.cfg.shopName || 'บ้านกรอบ อาร์ต แอนด์ เฟรม';
    nodes.push(shop);

    if (S.cfg.eventName) {
      const ev = document.createElement('div');
      ev.className = 'th-center th-sub';
      ev.textContent = S.cfg.eventName;
      nodes.push(ev);
    }

    const hr1 = document.createElement('hr'); hr1.className = 'th-hr'; nodes.push(hr1);
    const pmKey = s.paymentMethod || (Number(s.revenue) === 0 ? 'free' : 'cash');
    const pmText = PAYMENT_HINT_LABELS[pmKey] || 'เงินสด';
    nodes.push(buildThermalRow('เวลา:', fmtDateTime(s.createdAt || s.completedAt)));
    nodes.push(buildThermalRow('รหัส:', String(s.id || '-').slice(-10)));
    nodes.push(buildThermalRow('กรอบ:', s.frameName || LAYOUTS[s.layout] || '-'));
    nodes.push(buildThermalRow('พิมพ์:', `${s.printCount || 0} ใบ`));
    nodes.push(buildThermalRow('ยอดชำระ:', `${s.revenue ?? 0}฿ (${pmText})`, true));

    if (s.qrDataUrl) {
      const hr2 = document.createElement('hr'); hr2.className = 'th-hr'; nodes.push(hr2);
      const qr = document.createElement('img');
      qr.className = 'th-qr';
      qr.src = s.qrDataUrl;
      qr.alt = 'QR';
      nodes.push(qr);
      if (S.cfg.wifiSsid) {
        const w = document.createElement('div');
        w.className = 'th-foot';
        w.textContent = `Wi-Fi: ${S.cfg.wifiSsid}`;
        nodes.push(w);
      }
      const f = document.createElement('div');
      f.className = 'th-foot';
      f.textContent = 'สแกนรับรูป A6 & Live GIF ลงมือถือ';
      nodes.push(f);
    }

    root.replaceChildren(...nodes);
    window.print();
  }

  function printThermalZReport(sh) {
    const root = $('thermal-print-root');
    if (!root || !sh) return;
    root.dataset.width = Number(S.cfg.receiptWidthMm) === 58 ? '58' : '80';
    const bp = sh.byPayment || { cash: { count: 0, revenue: 0 }, transfer: { count: 0, revenue: 0 }, free: { count: 0, revenue: 0 } };
    const hr = () => { const el = document.createElement('hr'); el.className = 'th-hr'; return el; };
    const nodes = [];
    const t = document.createElement('div'); t.className = 'th-center th-title'; t.textContent = S.cfg.shopName || 'บ้านกรอบ อาร์ต แอนด์ เฟรม';
    const sub = document.createElement('div'); sub.className = 'th-center th-sub'; sub.textContent = 'Z-REPORT // สรุปยอดปิดกะ POS';
    nodes.push(t, sub, hr());
    nodes.push(buildThermalRow('เปิดกะ:', fmtDateTime(sh.openedAt)));
    if (sh.closedAt) nodes.push(buildThermalRow('ปิดกะ:', fmtDateTime(sh.closedAt)));
    nodes.push(buildThermalRow('ตู้:', S.cfg.boothName || S.cfg.boothId || '-'));
    nodes.push(hr());
    nodes.push(buildThermalRow('จำนวนรอบ:', `${sh.sessionsCount || 0} รอบ`));
    nodes.push(buildThermalRow('จำนวนใบพิมพ์:', `${sh.printsCount || 0} ใบ`));
    nodes.push(buildThermalRow(`เงินสด (${bp.cash?.count || 0}):`, `${bp.cash?.revenue || 0}฿`));
    nodes.push(buildThermalRow(`โอน QR (${bp.transfer?.count || 0}):`, `${bp.transfer?.revenue || 0}฿`));
    nodes.push(buildThermalRow(`ฟรี (${bp.free?.count || 0}):`, '0฿'));
    nodes.push(hr());
    nodes.push(buildThermalRow('รายรับรวม:', `${sh.revenue || 0}฿`, true));
    nodes.push(buildThermalRow('ต้นทุนพิมพ์:', `${sh.cost || 0}฿`));
    nodes.push(buildThermalRow('กำไรสุทธิ:', `${sh.profit || 0}฿`, true));
    if (sh.expectedCash !== undefined) {
      nodes.push(hr());
      nodes.push(buildThermalRow('เงินทอนเปิดกะ:', `${sh.openingCash || 0}฿`));
      nodes.push(buildThermalRow('เงินสดที่ควรมี:', `${sh.expectedCash}฿`, true));
      if (sh.actualCash !== null && sh.actualCash !== undefined) {
        nodes.push(buildThermalRow('เงินสดนับจริง:', `${sh.actualCash}฿`));
        nodes.push(buildThermalRow('ส่วนต่าง:', `${sh.cashDiff >= 0 ? '+' : ''}${sh.cashDiff}฿`, true));
      }
    }
    if (sh.note) {
      nodes.push(hr());
      const nt = document.createElement('div'); nt.className = 'th-foot'; nt.textContent = `หมายเหตุ: ${sh.note}`; nodes.push(nt);
    }
    root.replaceChildren(...nodes);
    window.print();
  }

  function formatShiftText(sh) {
    if (!sh) return '';
    const bp = sh.byPayment || { cash: { count: 0, revenue: 0 }, transfer: { count: 0, revenue: 0 }, free: { count: 0, revenue: 0 } };
    const lines = [
      `[Z-Report] ${S.cfg.shopName || 'บ้านกรอบ PhotoBooth'} (${S.cfg.boothName || '-'})`,
      `เวลา: ${fmtDateTime(sh.openedAt)} -> ${sh.closedAt ? fmtDateTime(sh.closedAt) : 'กะปัจจุบัน'}`,
      `รอบถ่าย: ${sh.sessionsCount || 0} รอบ • พิมพ์: ${sh.printsCount || 0} ใบ`,
      `เงินสด: ${bp.cash?.revenue || 0}฿ (${bp.cash?.count || 0}) | โอน QR: ${bp.transfer?.revenue || 0}฿ (${bp.transfer?.count || 0}) | ฟรี: ${bp.free?.count || 0} รอบ`,
      `รายรับรวม: ${sh.revenue || 0}฿ | ต้นทุน: ${sh.cost || 0}฿ | กำไรสุทธิ: ${sh.profit || 0}฿`
    ];
    if (sh.expectedCash !== undefined) {
      lines.push(`เงินสดที่ควรมีในลิ้นชัก: ${sh.expectedCash}฿ (เงินทอน ${sh.openingCash || 0}฿)`);
      if (sh.actualCash !== null && sh.actualCash !== undefined) {
        lines.push(`นับจริง: ${sh.actualCash}฿ (ส่วนต่าง ${sh.cashDiff >= 0 ? '+' : ''}${sh.cashDiff}฿)`);
      }
    }
    if (sh.note) lines.push(`หมายเหตุ: ${sh.note}`);
    return lines.join('\n');
  }

  function updateShiftDiffPreview() {
    const el = $('shift-diff-preview');
    if (!el) return;
    const cashRev = Number(S.currentShift?.byPayment?.cash?.revenue) || 0;
    const openVal = Math.max(0, Math.round(Number($('shift-opening-cash')?.value) || 0));
    const expected = openVal + cashRev;
    const rawActual = $('shift-actual-cash')?.value;
    if (rawActual === undefined || rawActual === '') {
      el.className = 'shift-diff-pill mt-sm';
      el.textContent = `ยอดเงินสดที่ควรมี: ${expected}฿ (ทอน ${openVal}฿ + เงินสด ${cashRev}฿)`;
      return;
    }
    const actual = Math.max(0, Math.round(Number(rawActual) || 0));
    const diff = actual - expected;
    el.className = `shift-diff-pill mt-sm ${diff === 0 ? 'is-ok' : 'is-warn'}`;
    el.textContent = `ควรมี ${expected}฿ • นับจริง ${actual}฿ • ส่วนต่าง ${diff >= 0 ? '+' : ''}${diff}฿`;
  }

  function renderShifts() {
    const cur = S.currentShift;
    if (cur) {
      const bp = cur.byPayment || {};
      if ($('sh-open-since')) $('sh-open-since').textContent = `เปิดกะ: ${fmtDateTime(cur.openedAt)}`;
      if ($('sh-sessions')) $('sh-sessions').textContent = `${cur.sessionsCount || 0} (${cur.printsCount || 0} ใบ)`;
      if ($('sh-cash')) $('sh-cash').textContent = `${bp.cash?.revenue || 0}฿ (${bp.cash?.count || 0})`;
      if ($('sh-transfer')) $('sh-transfer').textContent = `${bp.transfer?.revenue || 0}฿ (${bp.transfer?.count || 0})`;
      if ($('sh-profit')) $('sh-profit').textContent = `${cur.profit || 0}฿`;
      if ($('sh-free')) $('sh-free').textContent = `ฟรี ${bp.free?.count || 0} รอบ`;
    }
    updateShiftDiffPreview();

    const list = $('shifts-history-list');
    if (!list) return;
    if (!S.shifts.length) {
      const empty = document.createElement('p');
      empty.className = 'muted sm';
      empty.textContent = 'ยังไม่มีประวัติปิดกะ';
      list.replaceChildren(empty);
      return;
    }
    const cards = S.shifts.map((sh) => {
      const card = document.createElement('div');
      card.className = 'list-card';
      const info = document.createElement('div');
      info.className = 'list-info';
      const title = document.createElement('div');
      title.className = 'list-title';
      title.textContent = `ปิดกะ ${fmtDateTime(sh.closedAt)} • ${sh.revenue || 0}฿`;
      const meta = document.createElement('div');
      meta.className = 'muted sm tnum';
      const diffTxt = sh.cashDiff !== null && sh.cashDiff !== undefined ? ` • ส่วนต่าง ${sh.cashDiff >= 0 ? '+' : ''}${sh.cashDiff}฿` : '';
      meta.textContent = `${sh.sessionsCount || 0} รอบ • ${sh.printsCount || 0} ใบ • กำไร ${sh.profit || 0}฿${diffTxt}`;
      info.replaceChildren(title, meta);

      const acts = document.createElement('div');
      acts.className = 'row-gap';
      const printBtn = document.createElement('button');
      printBtn.type = 'button';
      printBtn.className = 'btn btn-sm';
      printBtn.dataset.shiftAct = 'print';
      printBtn.dataset.id = sh.id;
      printBtn.textContent = 'พิมพ์';
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-sm';
      copyBtn.dataset.shiftAct = 'copy';
      copyBtn.dataset.id = sh.id;
      copyBtn.textContent = 'คัดลอก';
      acts.replaceChildren(printBtn, copyBtn);
      card.replaceChildren(info, acts);
      return card;
    });
    list.replaceChildren(...cards);
  }

  async function loadSessions({ append = false, fallbackSessions = null, fallbackTotal = null } = {}) {
    if (!S.token || S.sessionsLoading) return;
    const offset = append ? S.sessions.length : 0;
    const limit = append ? GALLERY_PAGE_SIZE : Math.min(100, Math.max(GALLERY_PAGE_SIZE, S.sessions.length));
    const q = ($('gallery-search')?.value || '').trim();
    const pay = $('gallery-pay-filter')?.value || '';
    const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (q) qs.set('q', q);
    if (pay) qs.set('pay', pay);
    S.sessionsLoading = true;
    renderGallery();
    try {
      const r = await api(`/api/admin/sessions?${qs.toString()}`);
      S.sessionsPaginated = true;
      const incoming = Array.isArray(r.sessions) ? r.sessions : [];
      if (append) {
        const seen = new Set(S.sessions.map((x) => x.id));
        S.sessions = S.sessions.concat(incoming.filter((x) => x && x.id && !seen.has(x.id)));
      } else {
        S.sessions = incoming;
      }
      S.sessionsTotal = typeof r.total === 'number' ? r.total : S.sessions.length;
      S.sessionsHasMore = typeof r.hasMore === 'boolean' ? r.hasMore : S.sessions.length < S.sessionsTotal;
    } catch (err) {
      if (!append && Array.isArray(fallbackSessions)) {
        S.sessions = fallbackSessions;
        S.sessionsTotal = typeof fallbackTotal === 'number' ? fallbackTotal : fallbackSessions.length;
        S.sessionsHasMore = false;
      } else {
        throw err;
      }
    } finally {
      S.sessionsLoading = false;
      renderGallery();
    }
  }

  async function loadAll() {
    if (!S.token) return;
    try {
      const [st, dash, sessRes, camRes, fr, pr, jb, disk, an, peers, shRes] = await Promise.all([
        api('/api/state'), api('/api/admin/dashboard'),
        api(`/api/admin/sessions?limit=${GALLERY_PAGE_SIZE}&offset=0`).catch(() => null),
        api('/api/admin/cameras').catch(() => null),
        api('/api/admin/frames'), api('/api/admin/printers'),
        api('/api/admin/print-jobs'), api('/api/admin/storage'), api(`/api/admin/analytics?range=${S.anRange}`), api('/api/admin/peers'),
        api('/api/admin/shifts').catch(() => null)
      ]);
      applyState(st);
      if (Array.isArray(camRes?.cameras)) S.cameras = camRes.cameras;
      if (sessRes && Array.isArray(sessRes.sessions)) {
        S.sessionsPaginated = true;
        S.sessions = sessRes.sessions;
        S.sessionsTotal = typeof sessRes.total === 'number' ? sessRes.total : sessRes.sessions.length;
        S.sessionsHasMore = typeof sessRes.hasMore === 'boolean' ? sessRes.hasMore : S.sessions.length < S.sessionsTotal;
      }
      renderDashboard(dash);
      S.settingsDirty = false;
      renderSettings({ force: true });
      if (S.sessionsPaginated) renderGallery();
      if (typeof st.defaultCopies === 'number') {
        S.copies = st.defaultCopies;
        document.querySelectorAll('[data-copies]').forEach((x) => x.classList.toggle('active', Number(x.dataset.copies) === S.copies));
      }
      const initPrice = defaultPrice(S.copies);
      $('unlock-price').value = String(initPrice);
      syncPaymentFromPrice(initPrice);
      S.frames = fr.frames || []; renderFrames();
      S.printers = pr.printers || []; if (pr.selectedPrinter !== undefined) S.cfg.printerName = pr.selectedPrinter || ''; renderPrinters();
      S.jobs = jb.jobs || []; renderJobs();
      $('storage-pill').textContent = `${disk.sessionsCount} รอบ • ${disk.totalMB} MB`;
      if (shRes) { S.currentShift = shRes.current || null; S.shifts = shRes.shifts || []; renderShifts(); }
      renderAnalytics(an); renderPeers(peers); renderStatus();
    } catch (err) { if (S.token) toast(err.message, 'err'); }
  }

  function disconnectWs() { clearTimeout(S.wsTimer); clearInterval(S.pingTimer); if (S.ws) { S.ws.onclose = null; try { S.ws.close(); } catch {} S.ws = null; } }
  function connectWs() {
    if (!S.token) return;
    disconnectWs();
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws?role=admin&token=${encodeURIComponent(S.token)}`);
    S.ws = ws; $('ws-pill').className = 'pill p-warn'; $('ws-text').textContent = 'WS: กำลังเชื่อม';
    ws.onopen = () => { S.wsRetry = 0; $('ws-pill').className = 'pill p-ok'; $('ws-text').textContent = 'WS: สด'; S.pingTimer = setInterval(() => ws.readyState === 1 && ws.send('{"type":"PING"}'), 20000); };
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      const p = msg.payload || msg;
      if (['STATE_SYNC', 'UNLOCKED', 'FORCE_RESET', 'SETTINGS_UPDATED'].includes(msg.type)) applyState(p.settings || p);
      if (msg.type === 'KIOSK_STATUS' && typeof p.kioskCount === 'number') { S.kioskCount = p.kioskCount; renderStatus(); renderCameras(); }
      if (msg.type === 'KIOSK_CAMERAS' && Array.isArray(p.cameras)) { S.cameras = p.cameras; renderCameras(); }
      if (msg.type === 'DASHBOARD_UPDATED') {
        if (!S.token) return;
        if (p.today) renderDashboard(p); else api('/api/admin/dashboard').then(renderDashboard).catch(() => {});
        loadSessions({ append: false }).catch(() => {});
        refreshJobs().catch(() => {}); refreshStorage().catch(() => {}); refreshAnalytics().catch(() => {}); refreshShifts().catch(() => {});
      }
      if (msg.type === 'FRAMES_UPDATED') { if (Array.isArray(p.frames)) { S.frames = p.frames; renderFrames(); } else if (S.token) refreshFrames().catch(() => {}); }
    };
    ws.onclose = () => {
      clearInterval(S.pingTimer); if (!S.token) return;
      $('ws-pill').className = 'pill p-err'; $('ws-text').textContent = 'WS: ขาดการเชื่อม';
      S.wsTimer = setTimeout(() => { connectWs(); api('/api/state').then(applyState).catch(() => {}); }, Math.min(8000, 1000 * Math.pow(1.5, S.wsRetry++)));
    };
  }

  function logout(msg = '') {
    S.token = ''; safeSessionRemove(TOKEN_KEY); disconnectWs(); clearInterval(S.cdTimer);
    S.sessions = []; S.sessionsTotal = 0; S.sessionsHasMore = false; S.sessionsPaginated = false; S.cameras = []; S.settingsDirty = false;
    $('admin-app').classList.add('hidden'); $('login-screen').classList.remove('hidden'); $('pin-input').value = '';
    if (msg) { $('login-error').textContent = msg; $('login-error').classList.remove('hidden'); }
  }
  function closeModal(id) {
    const el = $(id);
    if (el) el.classList.add('hidden');
    if (!document.querySelector('.modal:not(.hidden)')) {
      document.body.classList.remove('modal-open');
    }
  }
  function enterApp() { $('login-error').classList.add('hidden'); $('login-screen').classList.add('hidden'); $('admin-app').classList.remove('hidden'); loadAll(); connectWs(); }
  function drawFrameAlignmentOverlay(layoutId) {
    const cv = $('frame-align-canvas');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    const sx = cv.width / 1240, sy = cv.height / 1748;
    const slots = LAYOUT_SLOTS[layoutId] || LAYOUT_SLOTS['4-grid'];
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    slots.forEach((sl, i) => {
      ctx.strokeRect(sl.x * sx, sl.y * sy, sl.w * sx, sl.h * sy);
      ctx.fillStyle = 'rgba(37, 99, 235, 0.85)';
      ctx.font = 'bold 11px sans-serif';
      ctx.fillText(`#${i + 1}`, sl.x * sx + 4, sl.y * sy + 13);
    });
    if (layoutId === 'dual-strip') {
      ctx.strokeStyle = 'rgba(220, 38, 38, 0.9)';
      ctx.beginPath(); ctx.moveTo(620 * sx, 0); ctx.lineTo(620 * sx, cv.height); ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  function renderFrameBuilderOnCanvas(cv, opts) {
    if (!cv) return;
    const ctx = cv.getContext('2d');
    const w = cv.width, h = cv.height, s = w / 1240;
    ctx.clearRect(0, 0, w, h);
    if (opts.style === 'gradient') {
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, opts.bg1); g.addColorStop(1, opts.bg2);
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    } else if (opts.style === 'film') {
      ctx.fillStyle = '#181412'; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      for (let y = 30 * s; y < h - 20 * s; y += 64 * s) {
        ctx.fillRect(10 * s, y, 18 * s, 28 * s);
        ctx.fillRect(w - 28 * s, y, 18 * s, 28 * s);
      }
    } else if (opts.style === 'dots') {
      ctx.fillStyle = opts.bg1; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = opts.bg2;
      for (let y = 40 * s; y < h; y += 95 * s) {
        for (let x = 40 * s; x < w; x += 95 * s) {
          ctx.beginPath(); ctx.arc(x, y, 16 * s, 0, Math.PI * 2); ctx.fill();
        }
      }
    } else {
      ctx.fillStyle = opts.bg1; ctx.fillRect(0, 0, w, h);
    }
    const slots = LAYOUT_SLOTS[opts.layout] || LAYOUT_SLOTS['4-grid'];
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    slots.forEach((sl) => {
      ctx.fillStyle = '#000';
      ctx.fillRect(sl.x * s, sl.y * s, sl.w * s, sl.h * s);
    });
    ctx.restore();
    ctx.strokeStyle = opts.bg2;
    ctx.lineWidth = Math.max(1.5, 4 * s);
    slots.forEach((sl) => ctx.strokeRect(sl.x * s, sl.y * s, sl.w * s, sl.h * s));
    ctx.fillStyle = opts.style === 'film' ? '#fff8ef' : opts.textColor;
    ctx.textAlign = 'center';
    if (opts.title) {
      ctx.font = `bold ${Math.round(52 * s)}px Prompt, sans-serif`;
      ctx.fillText(opts.title, w / 2, 102 * s);
    }
    if (opts.sub) {
      ctx.font = `600 ${Math.round(30 * s)}px Prompt, sans-serif`;
      ctx.fillText(opts.sub, w / 2, (opts.layout === 'dual-strip' ? 1630 : 1620) * s);
    }
  }

  function getFrameBuilderOpts() {
    return {
      name: ($('fb-name')?.value || 'กรอบอีเวนต์').trim(),
      layout: $('fb-layout')?.value || '4-grid',
      style: $('fb-style')?.value || 'solid',
      bg1: $('fb-bg1')?.value || '#fff7ed',
      bg2: $('fb-bg2')?.value || '#fbcfe8',
      title: ($('fb-title')?.value || '').trim(),
      sub: ($('fb-sub')?.value || '').trim(),
      textColor: $('fb-text-color')?.value || '#261c16'
    };
  }

  async function openPromptPayModal(amountVal, overrideId = '') {
    try {
      const qs = new URLSearchParams({ amount: String(Math.max(0, Number(amountVal) || 0)) });
      if (overrideId) qs.set('id', overrideId);
      const r = await api(`/api/admin/promptpay-qr?${qs.toString()}`);
      $('pp-qr-img').src = r.qrDataUrl;
      $('pp-amount').textContent = `${r.amount}฿`;
      $('pp-id-label').textContent = `PromptPay: ${r.promptPayId}`;
      $('promptpay-modal').classList.remove('hidden');
      document.body.classList.add('modal-open');
    } catch (e) { toast(e.message, 'err'); }
  }

  function confirmAction(title, msg, cb) { $('confirm-title').textContent = title; $('confirm-msg').textContent = msg; S.confirmCb = cb; $('confirm-modal').classList.remove('hidden'); document.body.classList.add('modal-open'); }
  async function saveSettings(patch, okMsg) {
    try { const r = await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify(patch) }); applyState(r.settings || patch); const np = defaultPrice(S.copies); $('unlock-price').value = String(np); syncPaymentFromPrice(np); if (Sfx) Sfx.playSparkle(); toast(okMsg || 'บันทึกการตั้งค่าแล้ว', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  }
  async function doReprint(sessionId) {
    try { await api('/api/admin/reprint', { method: 'POST', body: JSON.stringify(sessionId ? { sessionId } : {}) }); if (Sfx) Sfx.playCashRegister(); toast('ส่งคำสั่งพิมพ์ซ้ำ 1 ใบแล้ว', 'ok'); api('/api/admin/dashboard').then(renderDashboard).catch(() => {}); loadSessions({ append: false }).catch(() => {}); refreshJobs().catch(() => {}); }
    catch (e) { toast(e.message, 'err'); }
  }

  function bindEvents() {
    $('login-form').addEventListener('submit', async (e) => {
      e.preventDefault(); const pin = $('pin-input').value.trim(); if (!pin) return;
      $('login-btn').disabled = true; $('login-error').classList.add('hidden');
      try { const d = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ pin }) }); S.token = d.token; safeSessionSet(TOKEN_KEY, d.token); $('pin-input').value = ''; if (Sfx) Sfx.playUnlock(); enterApp(); }
      catch (err) { $('login-error').textContent = err.message; $('login-error').classList.remove('hidden'); if (Sfx) { Sfx.playError(); Sfx.pulsePop($('pin-input'), 'fx-shake'); } }
      finally { $('login-btn').disabled = false; }
    });
    document.querySelectorAll('.key-btn').forEach((b) => b.addEventListener('click', () => {
      if (Sfx) { Sfx.unlock(); Sfx.playTap(); }
      const k = b.dataset.key; if (k === 'clear') $('pin-input').value = ''; else if (k === 'back') $('pin-input').value = $('pin-input').value.slice(0, -1); else if ($('pin-input').value.length < 12) $('pin-input').value += k;
    }));
    document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => { if (Sfx) { Sfx.unlock(); Sfx.playTap(); } switchTab(b.dataset.tab); }));
    $('ops-alerts')?.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-jump-tab]');
      if (b) switchTab(b.dataset.jumpTab);
    });
    const updatePaper = async (action, amount) => {
      try {
        const threshVal = $('paper-threshold-inp')?.value;
        const r = await api('/api/admin/paper', {
          method: 'POST',
          body: JSON.stringify({
            action,
            amount,
            ...(threshVal !== '' && threshVal !== undefined ? { paperLowThreshold: Number(threshVal) } : {})
          })
        });
        if (r.health) renderHealth(r.health);
        toast(`อัปเดตกระดาษคงเหลือเป็น ${r.paperRemaining} แผ่นแล้ว`, 'ok');
      } catch (e) { toast(e.message, 'err'); }
    };
    document.querySelectorAll('[data-paper-add]').forEach((b) => b.addEventListener('click', () => updatePaper('add', Number(b.dataset.paperAdd))));
    $('paper-set-btn')?.addEventListener('click', () => {
      const val = Number($('paper-set-inp')?.value);
      if (!Number.isFinite(val) || val < 0) return toast('กรุณาระบุจำนวนแผ่น >= 0', 'err');
      updatePaper('set', val);
    });
    $('paper-threshold-inp')?.addEventListener('change', () => {
      const rem = S.health?.paperRemaining ?? S.cfg.paperRemaining ?? 100;
      updatePaper('set', rem);
    });
    $('pos-mode-btn').addEventListener('click', () => {
      if (Sfx) { Sfx.unlock(); Sfx.playTap(); }
      applyPosMode(!document.body.classList.contains('pos-compact'));
    });
    $('admin-sound-btn')?.addEventListener('click', () => {
      const next = $('admin-sound-btn').getAttribute('aria-pressed') !== 'true';
      applyAdminSound(next);
      if (next && Sfx) { Sfx.unlock(); Sfx.playSparkle(); }
    });
    $('admin-mode-btn').addEventListener('click', () => {
      if (Sfx) { Sfx.unlock(); Sfx.playTap(); }
      applyAdminMode(document.documentElement.dataset.adminMode === 'dark' ? 'light' : 'dark');
    });
    $('logout-btn').addEventListener('click', () => {
      if (Sfx) Sfx.playStepBack();
      if (S.token) fetch('/api/admin/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + S.token } }).catch(() => {});
      logout('');
    });
    $('lan-btn').addEventListener('click', async () => { if (!S.lanUrl) return; if (Sfx) { Sfx.unlock(); Sfx.playTap(); } try { await navigator.clipboard.writeText(S.lanUrl); toast('คัดลอกลิงก์ LAN แล้ว', 'ok'); } catch { toast(S.lanUrl); } });
    document.querySelectorAll('[data-copies]').forEach((b) => b.addEventListener('click', () => { if (Sfx) { Sfx.unlock(); Sfx.playTap(); Sfx.pulsePop(b); } selectCopies(b.dataset.copies); }));
    $('copy-minus-btn')?.addEventListener('click', () => { if (Sfx) { Sfx.unlock(); Sfx.playTap(); } selectCopies(S.copies - 1); });
    $('copy-plus-btn')?.addEventListener('click', () => { if (Sfx) { Sfx.unlock(); Sfx.playTap(); } selectCopies(S.copies + 1); });
    $('show-promptpay-btn')?.addEventListener('click', () => openPromptPayModal($('unlock-price').value));
    $('pp-test-btn')?.addEventListener('click', () => openPromptPayModal(S.cfg.price1Copy || 100, $('s-promptPayId')?.value || ''));
    document.querySelectorAll('[data-pay]').forEach((b) => b.addEventListener('click', () => { if (Sfx) { Sfx.unlock(); Sfx.playTap(); Sfx.pulsePop(b); } setPaymentMethod(b.dataset.pay, { syncPrice: true }); }));
    $('price-normal-btn').addEventListener('click', () => {
      if (Sfx) Sfx.playTap();
      const p = defaultPrice(S.copies);
      $('unlock-price').value = String(p);
      syncPaymentFromPrice(p);
    });
    $('price-free-btn').addEventListener('click', () => { if (Sfx) Sfx.playTap(); setPaymentMethod('free', { syncPrice: true }); });
    $('unlock-price').addEventListener('input', () => syncPaymentFromPrice($('unlock-price').value));

    $('unlock-btn').addEventListener('click', async () => {
      $('unlock-btn').disabled = true;
      try {
        const d = await api('/api/admin/unlock', {
          method: 'POST',
          body: JSON.stringify({ copies: S.copies, priceOverride: $('unlock-price').value, paymentMethod: S.paymentMethod })
        });
        S.state = d.state || 'UNLOCKED';
        if (d.session) S.activeSession = d.session;
        renderStatus();
        if (Sfx) { Sfx.unlock(); Sfx.playCashRegister(); Sfx.pulsePop($('unlock-btn')); }
        toast('ปลดล็อกตู้แล้ว', 'ok');
      } catch (e) { toast(e.message, 'err'); api('/api/state').then(applyState).catch(() => {}); }
    });
    $('print-latest-slip-btn')?.addEventListener('click', () => {
      const latest = S.sessions[0];
      if (!latest) return toast('ยังไม่มีรอบถ่ายสำหรับพิมพ์สลิป', 'err');
      printThermalSessionSlip(latest);
    });
    $('sm-print-slip')?.addEventListener('click', () => {
      const s = S.sessions.find((x) => x.id === S.modalSid);
      if (s) printThermalSessionSlip(s);
    });
    $('receipt-w-58')?.addEventListener('click', () => saveSettings({ receiptWidthMm: 58 }, 'ตั้งขนาดสลิปเป็น 58 mm แล้ว'));
    $('receipt-w-80')?.addEventListener('click', () => saveSettings({ receiptWidthMm: 80 }, 'ตั้งขนาดสลิปเป็น 80 mm แล้ว'));
    $('shift-opening-cash')?.addEventListener('input', updateShiftDiffPreview);
    $('shift-actual-cash')?.addEventListener('input', updateShiftDiffPreview);
    $('shift-print-btn')?.addEventListener('click', () => {
      if (!S.currentShift) return toast('กำลังโหลดยอดกะปัจจุบัน...', 'err');
      const openVal = Math.max(0, Math.round(Number($('shift-opening-cash')?.value) || 0));
      const cashRev = Number(S.currentShift?.byPayment?.cash?.revenue) || 0;
      const rawAct = $('shift-actual-cash')?.value;
      const actualVal = rawAct !== undefined && rawAct !== '' ? Math.max(0, Math.round(Number(rawAct) || 0)) : null;
      printThermalZReport({
        ...S.currentShift,
        openingCash: openVal,
        expectedCash: openVal + cashRev,
        actualCash: actualVal,
        cashDiff: actualVal !== null ? actualVal - (openVal + cashRev) : null,
        note: $('shift-note')?.value?.trim() || ''
      });
    });
    $('shift-copy-btn')?.addEventListener('click', async () => {
      const openVal = Math.max(0, Math.round(Number($('shift-opening-cash')?.value) || 0));
      const cashRev = Number(S.currentShift?.byPayment?.cash?.revenue) || 0;
      const rawAct = $('shift-actual-cash')?.value;
      const actualVal = rawAct !== undefined && rawAct !== '' ? Math.max(0, Math.round(Number(rawAct) || 0)) : null;
      const txt = formatShiftText({
        ...(S.currentShift || {}),
        openingCash: openVal,
        expectedCash: openVal + cashRev,
        actualCash: actualVal,
        cashDiff: actualVal !== null ? actualVal - (openVal + cashRev) : null,
        note: $('shift-note')?.value?.trim() || ''
      });
      try { await navigator.clipboard.writeText(txt); toast('คัดลอกสรุปยอดกะแล้ว', 'ok'); } catch { toast('คัดลอกไม่สำเร็จ', 'err'); }
    });
    $('shift-close-btn')?.addEventListener('click', () => {
      confirmAction('ยืนยันปิดกะ (Z-Report)', 'ต้องการบันทึกยอดปิดกะ POS และเริ่มนับรอบใหม่สำหรับกะถัดไปใช่หรือไม่?', async () => {
        try {
          const r = await api('/api/admin/shifts/close', {
            method: 'POST',
            body: JSON.stringify({
              openingCash: $('shift-opening-cash')?.value || 0,
              actualCash: $('shift-actual-cash')?.value || '',
              note: $('shift-note')?.value || ''
            })
          });
          S.currentShift = r.current || null;
          S.shifts = r.shifts || [];
          if ($('shift-actual-cash')) $('shift-actual-cash').value = '';
          if ($('shift-note')) $('shift-note').value = '';
          renderShifts();
          toast(`ปิดกะสำเร็จ (${r.shift?.revenue || 0}฿)`, 'ok');
        } catch (e) { toast(e.message, 'err'); }
      });
    });
    $('shifts-history-list')?.addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-shift-act]');
      if (!b) return;
      const sh = S.shifts.find((x) => x.id === b.dataset.id);
      if (!sh) return;
      if (b.dataset.shiftAct === 'print') printThermalZReport(sh);
      if (b.dataset.shiftAct === 'copy') {
        try { await navigator.clipboard.writeText(formatShiftText(sh)); toast('คัดลอก Z-Report แล้ว', 'ok'); } catch { toast('คัดลอกไม่สำเร็จ', 'err'); }
      }
    });

    $('reprint-latest-btn').addEventListener('click', () => doReprint(null));
    $('sm-reprint').addEventListener('click', () => S.modalSid && doReprint(S.modalSid));
    $('reset-btn').addEventListener('click', () => confirmAction('รีเซ็ตหน้าจอตู้', 'บังคับกลับหน้าพร้อมถ่ายทันทีใช่หรือไม่?', async () => {
      try { await api('/api/admin/reset', { method: 'POST' }); toast('รีเซ็ตหน้าจอตู้แล้ว', 'ok'); } catch (e) { toast(e.message, 'err'); }
    }));

    document.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => {
      document.querySelectorAll('[data-range]').forEach((x) => x.classList.toggle('active', x === b));
      S.anRange = b.dataset.range; refreshAnalytics().catch((e) => toast(e.message, 'err'));
    }));
    $('an-export-btn').addEventListener('click', async () => {
      if (!S.token) return;
      try {
        const res = await fetch(`/api/admin/analytics/export?range=${encodeURIComponent(S.anRange)}`, { headers: { Authorization: `Bearer ${S.token}` } });
        if (!res.ok) throw new Error('ดาวน์โหลด CSV ไม่สำเร็จ');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.download = `baan-krob-analytics-${S.anRange}.csv`; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (e) { toast(e.message, 'err'); }
    });

    $('refresh-peers-btn').addEventListener('click', () => refreshPeers().catch((e) => toast(e.message, 'err')));
    $('regen-pair-btn').addEventListener('click', async () => {
      try { const r = await api('/api/admin/pairing/regenerate', { method: 'POST' }); S.cfg.pairingCode = r.pairingCode; renderSettings(); refreshPeers().catch(() => {}); toast('สร้างรหัสจับคู่ใหม่แล้ว', 'ok'); } catch (e) { toast(e.message, 'err'); }
    });
    $('add-peer-btn').addEventListener('click', async () => {
      try { await api('/api/admin/peers', { method: 'POST', body: JSON.stringify({ url: $('peer-url').value.trim(), pairingCode: $('peer-code').value.trim() }) }); $('peer-url').value = $('peer-code').value = ''; await refreshPeers(); toast('จับคู่ตู้สำเร็จ', 'ok'); }
      catch (e) { toast(e.message, 'err'); }
    });
    const onPeerAct = async (ev) => {
      const b = ev.target.closest('[data-act]'); if (!b) return;
      const act = b.dataset.act, id = encodeURIComponent(b.dataset.id);
      if (act === 'del-peer') confirmAction('ยกเลิกจับคู่ตู้', `ยกเลิกเชื่อมต่อ "${b.dataset.name}" ใช่หรือไม่?`, async () => { try { await api(`/api/admin/peers/${id}`, { method: 'DELETE' }); await refreshPeers(); toast('ยกเลิกจับคู่แล้ว', 'ok'); } catch (e) { toast(e.message, 'err'); } });
      if (act === 'peer-unlock') try { await api(`/api/admin/peers/${id}/unlock`, { method: 'POST', body: JSON.stringify({ copies: S.copies, priceOverride: $('unlock-price').value, paymentMethod: S.paymentMethod }) }); await refreshPeers(); toast('ปลดล็อกตู้ที่จับคู่แล้ว', 'ok'); } catch (e) { toast(e.message, 'err'); }
      if (act === 'peer-reset') try { await api(`/api/admin/peers/${id}/reset`, { method: 'POST' }); await refreshPeers(); toast('รีเซ็ตตู้ที่จับคู่แล้ว', 'ok'); } catch (e) { toast(e.message, 'err'); }
    };
    $('peers-control-list').addEventListener('click', onPeerAct);
    $('peers-list').addEventListener('click', onPeerAct);

    $('tab-settings')?.addEventListener('input', (ev) => {
      if (ev.target && ev.target.closest('.panel') && ev.target.id && ev.target.id.startsWith('s-')) {
        S.settingsDirty = true;
        $('settings-dirty-pill')?.classList.remove('hidden');
      }
    });
    $('tab-settings')?.addEventListener('change', (ev) => {
      if (ev.target && ev.target.closest('.panel') && ev.target.id && ev.target.id.startsWith('s-')) {
        S.settingsDirty = true;
        $('settings-dirty-pill')?.classList.remove('hidden');
      }
    });
    ['filterBrightness', 'filterContrast', 'filterSaturation'].forEach((k) => $(`s-${k}`).addEventListener('input', () => { $(`v-${k}`).textContent = Number($(`s-${k}`).value).toFixed(2); }));
    $('save-all-settings-btn').addEventListener('click', () => {
      const patch = {};
      CFG_TEXT.forEach((k) => { const el = $(`s-${k}`); if (el) patch[k] = el.value; });
      CFG_NUM.forEach((k) => { const el = $(`s-${k}`); if (el) patch[k] = Number(el.value); });
      CFG_BOOL.forEach((k) => { const el = $(`s-${k}`); if (el) patch[k] = el.checked; });
      S.settingsDirty = false;
      $('settings-dirty-pill')?.classList.add('hidden');
      saveSettings(patch, 'บันทึกการตั้งค่าทั้งหมดแล้ว');
    });
    $('export-cfg-btn').addEventListener('click', (e) => { e.preventDefault(); api('/api/admin/settings/export').then((d) => { const url = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = 'baan-krob-config.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }).catch((err) => toast(err.message, 'err')); });
    $('import-cfg-file').addEventListener('change', async () => {
      const f = $('import-cfg-file').files?.[0]; $('import-cfg-file').value = ''; if (!f) return;
      try { const obj = JSON.parse(await f.text()); const r = await api('/api/admin/settings/import', { method: 'POST', body: JSON.stringify(obj) }); S.settingsDirty = false; applyState(r.settings); renderSettings({ force: true }); toast('นำเข้าการตั้งค่าแล้ว', 'ok'); } catch (e) { toast(e.message, 'err'); }
    });
    $('reset-cfg-btn').addEventListener('click', () => confirmAction('คืนค่าเริ่มต้น', 'รีเซ็ตการตั้งค่าทั้งหมดกลับเป็นค่าโรงงาน (ยังคงรหัส PIN เดิมไว้) ใช่หรือไม่?', async () => {
      try { const r = await api('/api/admin/settings/reset', { method: 'POST' }); S.settingsDirty = false; applyState(r.settings); renderSettings({ force: true }); toast('คืนค่าเริ่มต้นเรียบร้อย', 'ok'); } catch (e) { toast(e.message, 'err'); }
    }));
    $('change-pin-btn').addEventListener('click', async () => {
      const currentPin = $('pin-cur').value.trim(), newPin = $('pin-new').value.trim(), conf = $('pin-confirm').value.trim();
      if (!currentPin || !newPin) return toast('กรุณากรอก PIN ปัจจุบันและ PIN ใหม่', 'err');
      if (newPin !== conf) return toast('PIN ใหม่และช่องยืนยันไม่ตรงกัน', 'err');
      try { await api('/api/admin/pin', { method: 'POST', body: JSON.stringify({ currentPin, newPin }) }); $('pin-cur').value = $('pin-new').value = $('pin-confirm').value = ''; api('/api/admin/health').then((r) => r.health && renderHealth(r.health)).catch(() => {}); toast('เปลี่ยนรหัส PIN สำเร็จ', 'ok'); } catch (e) { toast(e.message, 'err'); }
    });
    document.querySelectorAll('[data-clean-days]').forEach((b) => b.addEventListener('click', () => {
      const days = Number(b.dataset.cleanDays);
      confirmAction('ล้างรูปถ่ายในเครื่อง', days === 0 ? 'ลบรูปถ่ายทั้งหมดออกจากเครื่องใช่หรือไม่? (สถิติยอดขาย กรอบรูป และบัญชีกำไรยังอยู่ครบ)' : `ลบรูปถ่ายที่เก่ากว่า ${days} วัน ใช่หรือไม่?`, async () => {
        try { const r = await api('/api/admin/storage/cleanup', { method: 'POST', body: JSON.stringify({ olderThanDays: days }) }); toast(`ลบแล้ว ${r.removedCount} รอบ`, 'ok'); refreshStorage(); api('/api/admin/dashboard').then(renderDashboard).catch(() => {}); loadSessions({ append: false }).catch(() => {}); } catch (e) { toast(e.message, 'err'); }
      });
    }));

    $('refresh-cameras-btn').addEventListener('click', async () => {
      try {
        await refreshCameras();
        toast(S.cameras.length ? `พบกล้อง ${S.cameras.length} ตัว` : 'ไม่พบกล้องจากตู้ (ตรวจสอบว่าเปิดหน้าจอตู้แล้ว)', S.cameras.length ? 'ok' : '');
      } catch (e) { toast(e.message, 'err'); }
    });
    $('gallery-load-more').addEventListener('click', () => loadSessions({ append: true }).catch((e) => toast(e.message, 'err')));
    let galSearchTimer = null;
    $('gallery-search')?.addEventListener('input', () => {
      clearTimeout(galSearchTimer);
      galSearchTimer = setTimeout(() => loadSessions({ append: false }).catch(() => {}), 200);
    });
    $('gallery-pay-filter')?.addEventListener('change', () => loadSessions({ append: false }).catch(() => {}));
    $('backup-download-btn')?.addEventListener('click', async () => {
      if (!S.token) return;
      try {
        const res = await fetch('/api/admin/backup/download', { headers: { Authorization: `Bearer ${S.token}` } });
        if (!res.ok) throw new Error('ดาวน์โหลดไฟล์สำรองไม่สำเร็จ');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.download = `baan-krob-backup-${new Date().toISOString().slice(0, 10)}.zip`; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast('ดาวน์โหลดไฟล์สำรองข้อมูลแล้ว', 'ok');
      } catch (e) { toast(e.message, 'err'); }
    });
    $('dl-layout-guide-btn')?.addEventListener('click', () => {
      const layoutEl = document.querySelector('input[name="layout"]:checked') || document.querySelector('[name="layout"]');
      const layoutId = layoutEl ? layoutEl.value : '4-grid';
      const cv = document.createElement('canvas'); cv.width = 1240; cv.height = 1748;
      const ctx = cv.getContext('2d');
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.fillStyle = 'rgba(245, 243, 239, 0.9)'; ctx.fillRect(0, 0, 1240, 1748);
      const slots = LAYOUT_SLOTS[layoutId] || LAYOUT_SLOTS['4-grid'];
      ctx.save(); ctx.globalCompositeOperation = 'destination-out';
      slots.forEach((sl) => { ctx.fillStyle = '#000'; ctx.fillRect(sl.x, sl.y, sl.w, sl.h); });
      ctx.restore();
      ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 4;
      slots.forEach((sl, i) => {
        ctx.strokeRect(sl.x, sl.y, sl.w, sl.h);
        ctx.fillStyle = '#2563eb'; ctx.font = 'bold 28px sans-serif';
        ctx.fillText(`SLOT #${i + 1} (${sl.w}x${sl.h})`, sl.x + 16, sl.y + 42);
      });
      if (layoutId === 'dual-strip') {
        ctx.strokeStyle = '#dc2626'; ctx.setLineDash([12, 8]);
        ctx.beginPath(); ctx.moveTo(620, 0); ctx.lineTo(620, 1748); ctx.stroke();
      }
      cv.toBlob((blob) => {
        cv.width = 0; cv.height = 0;
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.download = `template-guide-${layoutId}-1240x1748.png`; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, 'image/png');
    });
    $('mode-mock').addEventListener('click', () => saveSettings({ printMode: 'mock' }, 'เปลี่ยนเป็นโหมดทดสอบ (Dry-Run)'));
    $('mode-live').addEventListener('click', () => saveSettings({ printMode: 'live' }, 'เปลี่ยนเป็นโหมดพิมพ์จริง (Live)'));
    $('save-printer-btn').addEventListener('click', () => saveSettings({ printerName: $('printer-select').value }, 'บันทึกเครื่องพิมพ์แล้ว'));
    $('refresh-printers-btn').addEventListener('click', async () => { try { const r = await api('/api/admin/printers'); S.printers = r.printers || []; renderPrinters(); toast('อัปเดตรายชื่อเครื่องพิมพ์แล้ว', 'ok'); } catch (e) { toast(e.message, 'err'); } });
    $('refresh-jobs-btn').addEventListener('click', () => refreshJobs().catch((e) => toast(e.message, 'err')));
    $('cal-print-btn').addEventListener('click', async () => {
      const box = $('cal-result'); box.className = 'alert hidden mt-sm';
      try { const r = await api('/api/admin/printers/test', { method: 'POST' }); box.textContent = r.printResult?.printed ? `ส่งพิมพ์ทดสอบ A6 แล้ว (${r.printResult.mode === 'mock' ? 'Dry-Run' : 'Live'})` : (r.printResult?.message || 'พิมพ์ไม่สำเร็จ'); box.className = `alert mt-sm ${r.printResult?.printed ? 'alert-ok' : 'alert-err'}`; refreshJobs().catch(() => {}); }
      catch (e) { box.textContent = e.message; box.className = 'alert alert-err mt-sm'; }
    });
    $('jobs-list').addEventListener('click', async (ev) => { const b = ev.target.closest('[data-act="retry-job"]'); if (!b) return; try { await api(`/api/admin/print-jobs/${encodeURIComponent(b.dataset.id)}/retry`, { method: 'POST' }); toast('สั่งพิมพ์ใหม่แล้ว', 'ok'); refreshJobs().catch(() => {}); } catch (e) { toast(e.message, 'err'); } });
    $('frame-file').addEventListener('change', () => {
      if (S.previewUrl) { URL.revokeObjectURL(S.previewUrl); S.previewUrl = null; }
      const f = $('frame-file').files?.[0];
      $('frame-file-name').textContent = f ? f.name : 'ยังไม่ได้เลือกไฟล์';
      if (!f) { $('frame-preview-box').classList.add('hidden'); return; }
      S.previewUrl = URL.createObjectURL(f);
      const previewImg = $('frame-preview-img');
      previewImg.onload = () => {
        const w = previewImg.naturalWidth, h = previewImg.naturalHeight;
        const okDim = w === 1240 && h === 1748;
        if ($('frame-meta-pill')) $('frame-meta-pill').textContent = `ขนาดไฟล์: ${w}×${h} px ${okDim ? '✓ พอดี 1240×1748' : '(ระบบจะปรับขนาดอัตโนมัติ)'}`;
        const lEl = document.querySelector('input[name="layout"]:checked');
        drawFrameAlignmentOverlay(lEl ? lEl.value : '4-grid');
      };
      previewImg.src = S.previewUrl;
      $('frame-preview-box').classList.remove('hidden');
    });
    document.querySelectorAll('input[name="layout"]').forEach((r) => r.addEventListener('change', () => {
      if (!$('frame-preview-box').classList.contains('hidden')) drawFrameAlignmentOverlay(r.value);
    }));
    ['fb-name', 'fb-layout', 'fb-style', 'fb-bg1', 'fb-bg2', 'fb-title', 'fb-sub', 'fb-text-color'].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener('input', () => renderFrameBuilderOnCanvas($('fb-canvas'), getFrameBuilderOpts()));
      if (el) el.addEventListener('change', () => renderFrameBuilderOnCanvas($('fb-canvas'), getFrameBuilderOpts()));
    });
    renderFrameBuilderOnCanvas($('fb-canvas'), getFrameBuilderOpts());
    $('fb-create-btn')?.addEventListener('click', async () => {
      const opts = getFrameBuilderOpts();
      if (!opts.name) return toast('กรุณาระบุชื่อกรอบที่จะบันทึก', 'err');
      $('fb-create-btn').disabled = true;
      try {
        const fullCv = document.createElement('canvas');
        fullCv.width = 1240; fullCv.height = 1748;
        renderFrameBuilderOnCanvas(fullCv, opts);
        const blob = await new Promise((resolve) => fullCv.toBlob(resolve, 'image/png'));
        fullCv.width = 0; fullCv.height = 0;
        if (!blob) throw new Error('สร้างไฟล์ PNG ไม่สำเร็จ');
        const fd = new FormData();
        fd.append('name', opts.name);
        fd.append('layout', opts.layout);
        fd.append('file', blob, 'custom-frame.png');
        await api('/api/admin/frames', { method: 'POST', body: fd });
        await refreshFrames();
        if (Sfx) Sfx.playSparkle();
        toast(`สร้างและเพิ่มกรอบ "${opts.name}" แล้ว`, 'ok');
      } catch (e) { toast(e.message, 'err'); }
      finally { $('fb-create-btn').disabled = false; }
    });
    $('frame-form').addEventListener('submit', async (ev) => {
      ev.preventDefault(); if (!$('frame-file').files?.[0]) return toast('กรุณาเลือกไฟล์กรอบรูป PNG', 'err');
      const layoutEl = document.querySelector('input[name="layout"]:checked') || document.querySelector('[name="layout"]');
      const fd = new FormData(); fd.append('name', $('frame-name').value.trim()); fd.append('layout', layoutEl ? layoutEl.value : '4-grid'); fd.append('file', $('frame-file').files[0]);
      $('frame-upload-btn').disabled = true; $('frame-warning').classList.add('hidden');
      try { const r = await api('/api/admin/frames', { method: 'POST', body: fd }); if (r.warning) { $('frame-warning').textContent = `⚠ ${r.warning}`; $('frame-warning').classList.remove('hidden'); } $('frame-form').reset(); $('frame-file-name').textContent = 'ยังไม่ได้เลือกไฟล์'; $('frame-preview-box').classList.add('hidden'); await refreshFrames(); toast('อัปโหลดกรอบรูปแล้ว', 'ok'); }
      catch (e) { toast(e.message, 'err'); } finally { $('frame-upload-btn').disabled = false; }
    });
    $('frames-list').addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-act]'); if (!b) return;
      if (b.dataset.act === 'toggle-frame') { try { await api(`/api/admin/frames/${encodeURIComponent(b.dataset.id)}`, { method: 'PATCH', body: JSON.stringify({ active: b.dataset.next === 'true' }) }); await refreshFrames(); } catch (e) { toast(e.message, 'err'); } }
      else if (b.dataset.act === 'move-frame') {
        const ids = S.frames.map((f) => f.id);
        const i = ids.indexOf(b.dataset.id), dir = Number(b.dataset.dir);
        const target = i + dir;
        if (i >= 0 && target >= 0 && target < ids.length) {
          [ids[i], ids[target]] = [ids[target], ids[i]];
          try { await api('/api/admin/frames/reorder', { method: 'POST', body: JSON.stringify({ ids }) }); await refreshFrames(); } catch (e) { toast(e.message, 'err'); }
        }
      }
      else if (b.dataset.act === 'rename-frame') {
        const nextName = window.prompt('ระบุชื่อกรอบรูปใหม่:', b.dataset.name || '');
        if (nextName && nextName.trim() && nextName.trim() !== b.dataset.name) {
          try { await api(`/api/admin/frames/${encodeURIComponent(b.dataset.id)}`, { method: 'PATCH', body: JSON.stringify({ name: nextName.trim() }) }); await refreshFrames(); toast('เปลี่ยนชื่อกรอบแล้ว', 'ok'); } catch (e) { toast(e.message, 'err'); }
        }
      }
      else if (b.dataset.act === 'del-frame') confirmAction('ลบกรอบรูป', `ต้องการลบ "${b.dataset.name}" ใช่หรือไม่?`, async () => { try { await api(`/api/admin/frames/${encodeURIComponent(b.dataset.id)}`, { method: 'DELETE' }); await refreshFrames(); toast('ลบกรอบรูปแล้ว', 'ok'); } catch (e) { toast(e.message, 'err'); } });
    });
    $('gallery-grid').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-act]'); if (!b) return;
      if (b.dataset.act === 'reprint') return doReprint(b.dataset.id);
      const s = S.sessions.find((x) => x.id === b.dataset.id); if (!s) return;
      S.modalSid = s.id; $('sm-title').textContent = `รอบถ่าย ${fmtTime(s.createdAt)}`;
      $('sm-meta').textContent = `${LAYOUTS[s.layout] || s.layout} • ${FILTERS[s.filter] || s.filter} • พิมพ์ ${s.printCount || 0} ใบ • รายรับ ${s.revenue ?? '-'}฿`;
      $('sm-photo').src = s.photoUrl || ''; $('sm-dl-photo').href = `/api/sessions/${encodeURIComponent(s.id)}/download/photo`;
      $('sm-gif-fig').classList.toggle('hidden', !s.gifUrl); $('sm-dl-gif').classList.toggle('hidden', !s.gifUrl);
      if (s.gifUrl) { $('sm-gif').src = s.gifUrl; $('sm-dl-gif').href = `/api/sessions/${encodeURIComponent(s.id)}/download/gif`; }
      const qrBox = $('sm-qr-box');
      if (qrBox) {
        qrBox.classList.add('hidden');
        fetch(`/api/sessions/${encodeURIComponent(s.id)}/public`).then((r) => r.json()).then((pub) => {
          if (S.modalSid !== s.id || !pub?.qrDataUrl) return;
          $('sm-qr-img').src = pub.qrDataUrl;
          if ($('sm-qr-url')) $('sm-qr-url').textContent = pub.downloadUrl || '';
          qrBox.classList.remove('hidden');
        }).catch(() => {});
      }
      const hasRaw = (Array.isArray(s.rawUrls) && s.rawUrls.length > 0) || (Array.isArray(s.rawFilenames) && s.rawFilenames.length > 0);
      $('sm-raw-section').classList.toggle('hidden', !hasRaw);
      const rawLinks = $('sm-raw-links');
      rawLinks.replaceChildren();
      if (hasRaw) {
        const rawCount = Math.max(1, Math.min(6, (Array.isArray(s.rawUrls) && s.rawUrls.length) || (Array.isArray(s.rawFilenames) && s.rawFilenames.length) || 4));
        const rawLabel = $('sm-raw-label');
        if (rawLabel) rawLabel.textContent = `ภาพต้นฉบับทั้ง ${rawCount} ช็อต`;
        const sid = encodeURIComponent(s.id);
        for (let i = 1; i <= rawCount; i += 1) {
          const a = document.createElement('a');
          a.className = 'btn btn-sm';
          a.href = `/api/sessions/${sid}/download/raw${i}`;
          a.setAttribute('download', '');
          a.textContent = `ช็อต ${i}`;
          rawLinks.appendChild(a);
        }
      }
      $('session-modal').classList.remove('hidden'); document.body.classList.add('modal-open');
    });
    document.querySelectorAll('[data-close]').forEach((n) => n.addEventListener('click', () => closeModal(n.dataset.close)));
    $('confirm-ok').addEventListener('click', async () => { const cb = S.confirmCb; S.confirmCb = null; closeModal('confirm-modal'); if (cb) await cb(); });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!$('confirm-modal').classList.contains('hidden')) { e.preventDefault(); closeModal('confirm-modal'); return; }
        if (!$('session-modal').classList.contains('hidden')) { e.preventDefault(); closeModal('session-modal'); return; }
        if (!$('promptpay-modal')?.classList.contains('hidden')) { e.preventDefault(); closeModal('promptpay-modal'); return; }
      }
      if ($('admin-app').classList.contains('hidden')) return;
      if ($('tab-control').classList.contains('hidden')) return;
      if (document.body.classList.contains('modal-open')) return;
      if (!$('confirm-modal').classList.contains('hidden') || !$('session-modal').classList.contains('hidden')) return;
      const t = e.target;
      if (t && (t.matches('input, textarea, select') || t.isContentEditable)) return;

      if (e.key === 'F1') { e.preventDefault(); selectCopies(1); return; }
      if (e.key === 'F2') { e.preventDefault(); selectCopies(2); return; }
      if (e.key === 'F3') { e.preventDefault(); selectCopies(0); return; }
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'r' || e.key === 'R')) {
        e.preventDefault();
        $('reset-btn').click();
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const active = document.activeElement;
        if (active && active.closest('button:not([data-copies]):not([data-pay]):not(#unlock-btn), a, .tab-btn')) return;
        e.preventDefault();
        if (!$('unlock-btn').disabled) $('unlock-btn').click();
      }
    });
  }

  try { applyAdminMode(localStorage.getItem(MODE_KEY) || 'light'); } catch { applyAdminMode('light'); }
  try { applyPosMode(localStorage.getItem(POS_MODE_KEY) === '1'); } catch { applyPosMode(false); }
  try { applyAdminSound(localStorage.getItem(ADMIN_SOUND_KEY) !== '0'); } catch { applyAdminSound(true); }
  bindEvents();
  if (S.token) api('/api/admin/verify', { silentAuth: true }).then(enterApp).catch(() => logout(''));
})();