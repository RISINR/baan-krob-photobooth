(() => {
  'use strict';

  const TOKEN_KEY = 'bk_admin_token';
  const STATES = {
    STANDBY: ['พร้อมถ่าย (ล็อกอยู่)', ''],
    UNLOCKED: ['ปลดล็อกแล้ว', 'p-ok'],
    CAPTURING: ['กำลังถ่าย', 'p-warn'],
    PROCESSING: ['กำลังประมวลผล', 'p-warn'],
    RESULT: ['กำลังแสดงผลลัพธ์', 'p-ok'],
  };
  const JOB_TYPES = { session: 'ถ่ายปกติ', reprint: 'พิมพ์ซ้ำ', calibration: 'ทดสอบ A6' };
  const JOB_STATUS = { sent: ['สำเร็จ', 'p-ok'], mock: ['ทดสอบ', 'p-warn'], failed: ['ล้มเหลว', 'p-err'] };
  const LAYOUTS = { '4-grid': '4 ช่อง A6', 'dual-strip': 'สตริปคู่ 2x6' };
  const FILTERS = { natural: 'ธรรมชาติ', 'zine-bw': 'ขาวดำ Zine', vintage: 'ฟิล์มวินเทจ' };

  const S = {
    token: sessionStorage.getItem(TOKEN_KEY) || '',
    state: 'STANDBY', activeSession: null, remaining: 0, kioskCount: 0, copies: 1,
    printMode: 'mock', printerName: '', theme: 'darkroom', captureMode: '6-pick-4',
    autoLockSeconds: 45, idleTimeoutSeconds: 180, lanUrl: '',
    sessions: [], frames: [], jobs: [], printers: [],
    ws: null, wsRetry: 0, wsTimer: null, pingTimer: null, cdTimer: null,
    modalSid: null, confirmCb: null, previewUrl: null,
  };

  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '-' : d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ' น.';
  };

  function toast(msg, kind = '') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    $('toast-box').appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  async function api(url, opts = {}) {
    const headers = new Headers(opts.headers || {});
    if (S.token) headers.set('Authorization', `Bearer ${S.token}`);
    if (opts.body && !(opts.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !url.includes('/api/admin/login')) {
      logout('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
      throw new Error(data.error || 'กรุณาเข้าสู่ระบบผู้ดูแล');
    }
    if (!res.ok || data.ok === false) throw new Error(data.error || `เกิดข้อผิดพลาด (${res.status})`);
    return data;
  }

  function applyTheme(theme) {
    if (theme && ['darkroom', 'gallery', 'zine'].includes(theme)) {
      S.theme = theme;
      document.documentElement.dataset.theme = theme;
      $('set-theme').value = theme;
    }
  }

  function applyState(p) {
    if (!p) return;
    if (p.state) S.state = p.state;
    if ('activeSession' in p) S.activeSession = p.activeSession;
    if (typeof p.remainingSeconds === 'number') S.remaining = p.remainingSeconds;
    if (typeof p.kioskCount === 'number') S.kioskCount = p.kioskCount;
    if (p.printMode) S.printMode = p.printMode;
    if (p.printerName !== undefined) S.printerName = p.printerName || '';
    if (p.theme) applyTheme(p.theme);
    if (p.captureMode) S.captureMode = p.captureMode;
    if (typeof p.autoLockSeconds === 'number') S.autoLockSeconds = p.autoLockSeconds;
    if (typeof p.idleTimeoutSeconds === 'number') S.idleTimeoutSeconds = p.idleTimeoutSeconds;
    if (p.shopName) $('shop-title').textContent = p.shopName;
    if (p.eventName) $('event-sub').textContent = ` • ${p.eventName}`;
    if (p.lanUrl) S.lanUrl = `${p.lanUrl.replace(/\/$/, '')}/admin`;
    renderStatus();
    renderSettings();
    clearInterval(S.cdTimer);
    if (S.state === 'RESULT' && S.remaining > 0) {
      S.cdTimer = setInterval(() => (--S.remaining > 0 ? renderStatus() : clearInterval(S.cdTimer)), 1000);
    }
  }

  function renderStatus() {
    const [label, cls] = STATES[S.state] || STATES.STANDBY;
    $('state-pill').className = `pill ${cls}`;
    $('state-text').textContent = S.state === 'RESULT' && S.remaining > 0 ? `${label} (${S.remaining} วิ)` : label;
    const online = S.kioskCount > 0;
    $('kiosk-pill').className = `pill ${online ? 'p-ok' : 'p-err'}`;
    $('kiosk-text').textContent = online ? `เชื่อมต่อตู้แล้ว (${S.kioskCount})` : 'ยังไม่พบหน้าจอตู้';
    $('lan-text').textContent = S.lanUrl ? S.lanUrl.replace(/^https?:\/\//, '') : 'LAN';
    const standby = S.state === 'STANDBY';
    $('unlock-btn').disabled = !standby;
    if (standby) {
      $('active-badge').classList.add('hidden');
      $('unlock-hint').textContent = `พร้อมปลดล็อก (${S.copies === 0 ? 'ไฟล์ดิจิทัล' : `พิมพ์ ${S.copies} ใบ`})`;
    } else {
      const c = S.activeSession?.copies;
      $('active-badge').textContent = typeof c === 'number' ? (c === 0 ? 'ดิจิทัล' : `พิมพ์ ${c} ใบ`) : label;
      $('active-badge').classList.remove('hidden');
      $('unlock-hint').textContent = `ตู้กำลังอยู่ในสถานะ "${label}"`;
    }
  }

  function renderSettings() {
    $('set-theme').value = S.theme;
    $('set-capture-mode').value = S.captureMode;
    $('set-autolock').value = S.autoLockSeconds;
    $('set-idle').value = S.idleTimeoutSeconds;
    $('mode-mock').classList.toggle('active', S.printMode !== 'live');
    $('mode-live').classList.toggle('active', S.printMode === 'live');
    if ($('printer-select').options.length) $('printer-select').value = S.printerName;
  }

  function renderDashboard(d) {
    if (!d) return;
    $('st-today-s').textContent = d.today?.sessionsCount ?? 0;
    $('st-today-p').textContent = d.today?.printsCount ?? 0;
    $('st-total-s').textContent = `สะสมทั้งหมด ${d.totals?.sessionsCount ?? 0} รอบ`;
    $('st-total-p').textContent = `สะสมทั้งหมด ${d.totals?.printsCount ?? 0} ใบ`;
    if (d.network?.adminUrl) S.lanUrl = d.network.adminUrl;
    if (d.settings) applyState(d.settings);
    S.sessions = Array.isArray(d.sessions) ? d.sessions : [];
    $('gallery-count').textContent = `${S.sessions.length} รายการ`;
    $('reprint-latest-btn').disabled = S.sessions.length === 0;
    $('gallery-grid').innerHTML = S.sessions.length ? S.sessions.map((s) => `
      <article class="g-card">
        <button type="button" class="g-thumb" data-act="view" data-id="${esc(s.id)}"><img src="${esc(s.thumbUrl || s.photoUrl || '')}" alt="รูปถ่าย" loading="lazy" /></button>
        <div class="g-body">
          <div class="row-gap" style="justify-content:space-between;font-size:.78rem"><strong>${esc(fmtTime(s.createdAt))}</strong><span class="muted">${s.printCount > 0 ? `พิมพ์ ${s.printCount} ใบ` : 'ดิจิทัล'}</span></div>
          <div class="muted sm">${esc(LAYOUTS[s.layout] || s.layout)} • ${esc(FILTERS[s.filter] || s.filter)}</div>
          <div class="grid-2"><button type="button" class="btn btn-sm" data-act="view" data-id="${esc(s.id)}">ดูภาพ</button><button type="button" class="btn btn-sm btn-primary" data-act="reprint" data-id="${esc(s.id)}">พิมพ์ซ้ำ</button></div>
        </div>
      </article>`).join('') : '<p class="muted center">ยังไม่มีประวัติรอบถ่าย</p>';
    renderStatus();
  }

  function renderPrinters() {
    const sel = $('printer-select');
    const opts = ['<option value="">เครื่องพิมพ์หลักของระบบ (Default)</option>']
      .concat(S.printers.map((p) => `<option value="${esc(p.name)}">${esc(p.name + (p.isDefault ? ' (ค่าเริ่มต้น)' : ''))}</option>`));
    if (S.printerName && !S.printers.some((p) => p.name === S.printerName)) {
      opts.push(`<option value="${esc(S.printerName)}">${esc(S.printerName)} (ที่ตั้งค่าไว้)</option>`);
    }
    sel.innerHTML = opts.join('');
    sel.value = S.printerName || '';
  }

  function renderJobs() {
    $('jobs-list').innerHTML = S.jobs.length ? S.jobs.map((j) => {
      const [stLabel, stCls] = JOB_STATUS[j.status] || ['ไม่ทราบ', ''];
      return `<div class="list-card"><div class="list-info">
        <div class="list-title">${esc(JOB_TYPES[j.type] || j.type)} • ${j.copies || 1} ใบ <span class="pill ${stCls}">${esc(stLabel)}</span></div>
        <div class="muted sm">${esc(fmtTime(j.createdAt))} • ${esc(j.printerName || 'Default')}${j.sessionId ? ` • ${esc(j.sessionId)}` : ''}</div>
        ${j.error ? `<div class="sm" style="color:var(--err)">${esc(j.error)}</div>` : ''}
      </div><button type="button" class="btn btn-sm" data-act="retry-job" data-id="${esc(j.id)}">พิมพ์ใหม่</button></div>`;
    }).join('') : '<p class="muted center">ยังไม่มีประวัติการพิมพ์</p>';
  }

  function renderFrames() {
    $('frames-count').textContent = `${S.frames.length} กรอบ`;
    $('frames-list').innerHTML = S.frames.length ? S.frames.map((f) => {
      const active = f.active !== false;
      const url = f.url || `/media/frames/${encodeURIComponent(f.filename)}`;
      return `<div class="list-card" style="opacity:${active ? 1 : 0.6}">
        <div class="frame-thumb checkerboard"><img src="${esc(url)}" alt="${esc(f.name)}" loading="lazy" /></div>
        <div class="list-info"><div class="list-title">${esc(f.name)}</div>
          <div class="muted sm">${esc(LAYOUTS[f.layout] || f.layout)}${f.isStarter ? ' • กรอบเริ่มต้น' : ''}</div>
          <div class="row-gap mt-sm">
            <button type="button" class="btn btn-sm ${active ? 'p-ok' : ''}" data-act="toggle-frame" data-id="${esc(f.id)}" data-next="${!active}">${active ? 'เปิดใช้งานอยู่' : 'ปิดใช้งาน'}</button>
            <button type="button" class="btn btn-sm btn-danger" data-act="del-frame" data-id="${esc(f.id)}" data-name="${esc(f.name)}">ลบ</button>
          </div>
        </div></div>`;
    }).join('') : '<p class="muted center">ยังไม่มีกรอบรูปในระบบ</p>';
  }

  const refreshJobs = () => api('/api/admin/print-jobs').then((r) => { S.jobs = r.jobs || r.printJobs || []; renderJobs(); });
  const refreshFrames = () => api('/api/admin/frames').then((r) => { S.frames = r.frames || []; renderFrames(); });

  async function loadAll() {
    try {
      const [st, dash, fr, pr, jb] = await Promise.all([
        api('/api/state'), api('/api/admin/dashboard'), api('/api/admin/frames'), api('/api/admin/printers'), api('/api/admin/print-jobs'),
      ]);
      applyState(st);
      renderDashboard(dash);
      S.frames = fr.frames || []; renderFrames();
      S.printers = pr.printers || [];
      if (pr.selectedPrinter !== undefined) S.printerName = pr.selectedPrinter || '';
      renderPrinters();
      S.jobs = jb.jobs || jb.printJobs || []; renderJobs();
    } catch (err) { if (S.token) toast(err.message, 'err'); }
  }

  function disconnectWs() {
    clearTimeout(S.wsTimer); clearInterval(S.pingTimer);
    if (S.ws) { S.ws.onclose = null; try { S.ws.close(); } catch {} S.ws = null; }
  }

  function connectWs() {
    if (!S.token) return;
    disconnectWs();
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws?role=admin`);
    S.ws = ws;
    $('ws-pill').className = 'pill p-warn'; $('ws-text').textContent = 'WS: กำลังเชื่อม';
    ws.onopen = () => {
      S.wsRetry = 0; $('ws-pill').className = 'pill p-ok'; $('ws-text').textContent = 'WS: สด';
      S.pingTimer = setInterval(() => ws.readyState === 1 && ws.send('{"type":"PING"}'), 20000);
    };
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      const p = msg.payload || msg.data || msg;
      if (['STATE_SYNC', 'UNLOCKED', 'FORCE_RESET', 'SETTINGS_UPDATED'].includes(msg.type)) applyState(p);
      if (msg.type === 'KIOSK_STATUS' && typeof p.kioskCount === 'number') { S.kioskCount = p.kioskCount; renderStatus(); }
      if (msg.type === 'DASHBOARD_UPDATED') {
        if (p.today) renderDashboard(p); else api('/api/admin/dashboard').then(renderDashboard).catch(() => {});
        refreshJobs().catch(() => {});
      }
      if (msg.type === 'FRAMES_UPDATED') {
        if (Array.isArray(p.frames)) { S.frames = p.frames; renderFrames(); } else refreshFrames().catch(() => {});
      }
    };
    ws.onclose = () => {
      clearInterval(S.pingTimer);
      if (!S.token) return;
      $('ws-pill').className = 'pill p-err'; $('ws-text').textContent = 'WS: ขาดการเชื่อม';
      S.wsTimer = setTimeout(() => { connectWs(); api('/api/state').then(applyState).catch(() => {}); }, Math.min(8000, 1000 * Math.pow(1.5, S.wsRetry++)));
    };
  }

  function logout(msg = '') {
    S.token = ''; sessionStorage.removeItem(TOKEN_KEY); disconnectWs(); clearInterval(S.cdTimer);
    $('admin-app').classList.add('hidden'); $('login-screen').classList.remove('hidden'); $('pin-input').value = '';
    if (msg) { $('login-error').textContent = msg; $('login-error').classList.remove('hidden'); }
  }

  function enterApp() {
    $('login-error').classList.add('hidden'); $('login-screen').classList.add('hidden'); $('admin-app').classList.remove('hidden');
    loadAll(); connectWs();
  }

  function confirmAction(title, msg, cb) {
    $('confirm-title').textContent = title; $('confirm-msg').textContent = msg; S.confirmCb = cb;
    $('confirm-modal').classList.remove('hidden');
  }

  async function saveSettings(patch, okMsg) {
    try {
      const r = await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify(patch) });
      applyState(r.settings || patch); toast(okMsg || 'บันทึกการตั้งค่าแล้ว', 'ok');
    } catch (e) { toast(e.message, 'err'); }
  }

  async function doReprint(sessionId) {
    try {
      await api('/api/admin/reprint', { method: 'POST', body: JSON.stringify(sessionId ? { sessionId } : {}) });
      toast('ส่งคำสั่งพิมพ์ซ้ำ 1 ใบแล้ว', 'ok');
      api('/api/admin/dashboard').then(renderDashboard).catch(() => {});
      refreshJobs().catch(() => {});
    } catch (e) { toast(e.message, 'err'); }
  }

  function bindEvents() {
    $('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pin = $('pin-input').value.trim();
      if (!pin) return;
      $('login-btn').disabled = true; $('login-error').classList.add('hidden');
      try {
        const d = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ pin }) });
        S.token = d.token; sessionStorage.setItem(TOKEN_KEY, d.token); $('pin-input').value = ''; enterApp();
      } catch (err) { $('login-error').textContent = err.message; $('login-error').classList.remove('hidden'); }
      finally { $('login-btn').disabled = false; }
    });

    document.querySelectorAll('.key-btn').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.key;
      if (k === 'clear') $('pin-input').value = '';
      else if (k === 'back') $('pin-input').value = $('pin-input').value.slice(0, -1);
      else if ($('pin-input').value.length < 12) $('pin-input').value += k;
    }));

    document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((x) => x.classList.toggle('active', x === b));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${b.dataset.tab}`));
    }));

    $('logout-btn').addEventListener('click', () => logout(''));
    $('lan-btn').addEventListener('click', async () => {
      if (!S.lanUrl) return;
      try { await navigator.clipboard.writeText(S.lanUrl); toast('คัดลอกลิงก์ LAN แล้ว', 'ok'); } catch { toast(S.lanUrl); }
    });

    document.querySelectorAll('[data-copies]').forEach((b) => b.addEventListener('click', () => {
      document.querySelectorAll('[data-copies]').forEach((x) => x.classList.toggle('active', x === b));
      S.copies = Number(b.dataset.copies); renderStatus();
    }));

    $('unlock-btn').addEventListener('click', async () => {
      $('unlock-btn').disabled = true;
      try {
        const d = await api('/api/admin/unlock', { method: 'POST', body: JSON.stringify({ copies: S.copies }) });
        S.state = d.state || 'UNLOCKED'; if (d.session) S.activeSession = d.session;
        renderStatus(); toast('ปลดล็อกตู้แล้ว', 'ok');
      } catch (e) { toast(e.message, 'err'); api('/api/state').then(applyState).catch(() => {}); }
    });

    $('reprint-latest-btn').addEventListener('click', () => doReprint(null));
    $('sm-reprint').addEventListener('click', () => S.modalSid && doReprint(S.modalSid));
    $('reset-btn').addEventListener('click', () => confirmAction('รีเซ็ตหน้าจอตู้', 'บังคับกลับหน้าพร้อมถ่ายทันทีใช่หรือไม่?', async () => {
      try { await api('/api/admin/reset', { method: 'POST' }); toast('รีเซ็ตหน้าจอตู้แล้ว', 'ok'); } catch (e) { toast(e.message, 'err'); }
    }));

    $('save-settings-btn').addEventListener('click', () => saveSettings({
      theme: $('set-theme').value, captureMode: $('set-capture-mode').value,
      autoLockSeconds: Number($('set-autolock').value), idleTimeoutSeconds: Number($('set-idle').value),
    }));
    $('mode-mock').addEventListener('click', () => saveSettings({ printMode: 'mock' }, 'เปลี่ยนเป็นโหมดทดสอบ (Dry-Run)'));
    $('mode-live').addEventListener('click', () => saveSettings({ printMode: 'live' }, 'เปลี่ยนเป็นโหมดพิมพ์จริง (Live)'));
    $('save-printer-btn').addEventListener('click', () => saveSettings({ printerName: $('printer-select').value }, 'บันทึกเครื่องพิมพ์แล้ว'));

    $('refresh-printers-btn').addEventListener('click', async () => {
      try { const r = await api('/api/admin/printers'); S.printers = r.printers || []; renderPrinters(); toast('อัปเดตรายชื่อเครื่องพิมพ์แล้ว', 'ok'); }
      catch (e) { toast(e.message, 'err'); }
    });
    $('refresh-jobs-btn').addEventListener('click', () => refreshJobs().catch((e) => toast(e.message, 'err')));

    $('cal-print-btn').addEventListener('click', async () => {
      const box = $('cal-result'); box.className = 'alert hidden mt-sm';
      try {
        const r = await api('/api/admin/printers/test', { method: 'POST' });
        const ok = r.printResult?.printed;
        box.textContent = ok ? `ส่งพิมพ์ทดสอบ A6 แล้ว (${r.printResult.mode === 'mock' ? 'Dry-Run' : 'Live'})` : (r.printResult?.message || 'พิมพ์ไม่สำเร็จ');
        box.className = `alert mt-sm ${ok ? 'alert-ok' : 'alert-err'}`;
        refreshJobs().catch(() => {});
      } catch (e) { box.textContent = e.message; box.className = 'alert alert-err mt-sm'; }
    });

    $('jobs-list').addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-act="retry-job"]');
      if (!b) return;
      try { await api(`/api/admin/print-jobs/${encodeURIComponent(b.dataset.id)}/retry`, { method: 'POST' }); toast('สั่งพิมพ์ใหม่แล้ว', 'ok'); refreshJobs().catch(() => {}); }
      catch (e) { toast(e.message, 'err'); }
    });

    $('frame-file').addEventListener('change', () => {
      if (S.previewUrl) { URL.revokeObjectURL(S.previewUrl); S.previewUrl = null; }
      const f = $('frame-file').files?.[0];
      if (!f) { $('frame-preview-box').classList.add('hidden'); return; }
      S.previewUrl = URL.createObjectURL(f); $('frame-preview-img').src = S.previewUrl; $('frame-preview-box').classList.remove('hidden');
    });

    $('frame-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData();
      fd.append('name', $('frame-name').value.trim());
      fd.append('layout', document.querySelector('input[name="layout"]:checked').value);
      fd.append('file', $('frame-file').files[0]);
      $('frame-upload-btn').disabled = true; $('frame-warning').classList.add('hidden');
      try {
        const r = await api('/api/admin/frames', { method: 'POST', body: fd });
        if (r.warning) { $('frame-warning').textContent = `⚠ ${r.warning}`; $('frame-warning').classList.remove('hidden'); }
        $('frame-form').reset(); $('frame-preview-box').classList.add('hidden');
        await refreshFrames(); toast('อัปโหลดกรอบรูปแล้ว', 'ok');
      } catch (e) { toast(e.message, 'err'); } finally { $('frame-upload-btn').disabled = false; }
    });

    $('frames-list').addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'toggle-frame') {
        try { await api(`/api/admin/frames/${encodeURIComponent(b.dataset.id)}`, { method: 'PATCH', body: JSON.stringify({ active: b.dataset.next === 'true' }) }); await refreshFrames(); }
        catch (e) { toast(e.message, 'err'); }
      } else if (b.dataset.act === 'del-frame') {
        confirmAction('ลบกรอบรูป', `ต้องการลบ "${b.dataset.name}" ใช่หรือไม่?`, async () => {
          try { await api(`/api/admin/frames/${encodeURIComponent(b.dataset.id)}`, { method: 'DELETE' }); await refreshFrames(); toast('ลบกรอบรูปแล้ว', 'ok'); }
          catch (e) { toast(e.message, 'err'); }
        });
      }
    });

    $('gallery-grid').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'reprint') return doReprint(b.dataset.id);
      const s = S.sessions.find((x) => x.id === b.dataset.id);
      if (!s) return;
      S.modalSid = s.id;
      $('sm-title').textContent = `รอบถ่าย ${fmtTime(s.createdAt)}`;
      $('sm-meta').textContent = `${LAYOUTS[s.layout] || s.layout} • ${FILTERS[s.filter] || s.filter} • พิมพ์ ${s.printCount || 0} ใบ`;
      $('sm-photo').src = s.photoUrl || ''; $('sm-gif').src = s.gifUrl || '';
      $('sm-dl-photo').href = `/api/sessions/${encodeURIComponent(s.id)}/download/photo`;
      $('sm-dl-gif').href = `/api/sessions/${encodeURIComponent(s.id)}/download/gif`;
      $('session-modal').classList.remove('hidden');
    });

    document.querySelectorAll('[data-close]').forEach((n) => n.addEventListener('click', () => $(n.dataset.close).classList.add('hidden')));
    $('confirm-ok').addEventListener('click', async () => {
      const cb = S.confirmCb; S.confirmCb = null; $('confirm-modal').classList.add('hidden'); if (cb) await cb();
    });
  }

  bindEvents();
  if (S.token) api('/api/admin/verify').then(enterApp).catch(() => logout(''));
})();
