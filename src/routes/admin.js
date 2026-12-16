const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const QRCode = require('qrcode');

const { LAYOUTS, getLayout } = require('../layouts');
const { buildPromptPayPayload, normalizePromptPayId } = require('../promptpay');

function mountAdminRoutes(app, ctx) {
  const retryingJobs = new Set();
  const {
    authManager, configManager, storage, stateMachine, printer, compositor,
    wsHub, uploadFrame, multerWrap, safePath, fail, sendErr,
    parseUnlockInput, allowedPaymentMethods, applyCompositorMemoryProfile, buildBackupZip, getNet, getSettingsPayload,
    getAdminSettingsPayload, getHealthPayload, getDashboardPayload, listFrames,
    executePrint, recordSessionPrint, syncState, syncDash
  } = ctx;

  const { requireAdmin, requirePairingCode } = authManager;

  app.post('/api/admin/login', (req, res) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const r = authManager.login(ip, req.body?.pin);
    return r.ok ? res.json({ ok: true, token: r.token }) : fail(res, r.status, r.error);
  });
  app.post('/api/admin/logout', requireAdmin, (req, res) => {
    authManager.logout(authManager.extractToken(req));
    return res.json({ ok: true });
  });
  app.get('/api/admin/verify', requireAdmin, (req, res) => res.json({ ok: true }));

  app.post('/api/admin/unlock', requireAdmin, (req, res) => {
    try {
      const session = stateMachine.unlock(parseUnlockInput(req.body || {}));
      wsHub.broadcast('UNLOCKED', { session, state: stateMachine.getState() }); syncState();
      res.json({ ok: true, state: stateMachine.getState(), session });
    } catch (err) { sendErr(res, err); }
  });
  app.get('/api/pair/status', requirePairingCode, (req, res) => {
    const cfg = configManager.get(), stats = storage.getStats();
    res.json({ ok: true, boothId: cfg.boothId, boothName: cfg.boothName, state: stateMachine.getState(), kioskCount: wsHub.getKioskCount(), printMode: cfg.printMode, today: stats.today, totals: stats.totals });
  });
  app.post('/api/pair/unlock', requirePairingCode, (req, res) => {
    try {
      const session = stateMachine.unlock(parseUnlockInput(req.body || {}));
      wsHub.broadcast('UNLOCKED', { session, state: stateMachine.getState() }); syncState();
      res.json({ ok: true, state: stateMachine.getState(), session });
    } catch (err) { sendErr(res, err); }
  });
  app.post('/api/pair/reset', requirePairingCode, (req, res) => {
    stateMachine.forceReset();
    wsHub.broadcast('FORCE_RESET', { state: stateMachine.getState() }); syncState();
    res.json({ ok: true, state: stateMachine.getState() });
  });
  app.post('/api/admin/reset', requireAdmin, (req, res) => {
    stateMachine.forceReset();
    wsHub.broadcast('FORCE_RESET', { state: stateMachine.getState() }); syncState();
    res.json({ ok: true, state: stateMachine.getState() });
  });
  app.post('/api/admin/reprint', requireAdmin, async (req, res) => {
    const id = req.body?.sessionId ? String(req.body.sessionId).trim() : '';
    const s = id ? storage.getSessionById(id) : storage.getLatestSession();
    if (!s) return fail(res, 404, 'ไม่พบรอบถ่ายที่ต้องการพิมพ์ซ้ำ');
    const fp = safePath(storage.sessionsDir, s.id, 'photo.png');
    if (!fp || !fs.existsSync(fp)) return fail(res, 404, 'ไม่พบไฟล์รูปภาพสำหรับพิมพ์ซ้ำ');
    const r = await executePrint({ filePath: fp, copies: 1, type: 'reprint', sessionId: s.id });
    if (!r.ok) { syncDash(); return res.status(500).json({ ok: false, error: `พิมพ์ซ้ำไม่สำเร็จ: ${r.error}`, job: r.job, printResult: r.printResult }); }
    return res.json({ ok: true, session: recordSessionPrint(s.id, 1), job: r.job, printResult: r.printResult });
  });

  app.patch('/api/admin/settings', requireAdmin, (req, res) => {
    try {
      configManager.update(req.body || {});
      if (typeof applyCompositorMemoryProfile === 'function') applyCompositorMemoryProfile();
      wsHub.broadcast('SETTINGS_UPDATED', { settings: getSettingsPayload() }); syncState(); syncDash();
      res.json({ ok: true, settings: getAdminSettingsPayload() });
    } catch (err) { fail(res, 400, err.message); }
  });
  app.post('/api/admin/pin', requireAdmin, (req, res) => {
    const { currentPin, newPin } = req.body || {};
    if (!authManager.verifyPin(currentPin)) return fail(res, 401, 'รหัส PIN ปัจจุบันไม่ถูกต้อง');
    try {
      configManager.setPin(newPin);
      authManager.revokeOthers(authManager.extractToken(req));
      return res.json({ ok: true });
    } catch (err) { return fail(res, 400, err.message); }
  });
  app.post('/api/admin/settings/reset', requireAdmin, (req, res) => {
    configManager.resetDefaults();
    if (typeof applyCompositorMemoryProfile === 'function') applyCompositorMemoryProfile();
    wsHub.broadcast('SETTINGS_UPDATED', { settings: getSettingsPayload() }); syncState(); syncDash();
    return res.json({ ok: true, settings: getAdminSettingsPayload() });
  });
  app.get('/api/admin/settings/export', requireAdmin, (req, res) => {
    res.setHeader('Content-Disposition', 'attachment; filename="baan-krob-config.json"');
    res.type('application/json').send(JSON.stringify(getAdminSettingsPayload(), null, 2) + '\n');
  });
  app.post('/api/admin/settings/import', requireAdmin, (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? { ...req.body } : null;
      if (!body) return fail(res, 400, 'ไฟล์ตั้งค่าต้องเป็น JSON Object');
      delete body.adminPin;
      configManager.update(body);
      if (typeof applyCompositorMemoryProfile === 'function') applyCompositorMemoryProfile();
      wsHub.broadcast('SETTINGS_UPDATED', { settings: getSettingsPayload() }); syncState(); syncDash();
      return res.json({ ok: true, settings: getAdminSettingsPayload() });
    } catch (err) { return fail(res, 400, err.message); }
  });

  app.get('/api/admin/promptpay-qr', requireAdmin, async (req, res) => {
    const cfg = configManager.get();
    const rawId = req.query?.id ? String(req.query.id).trim() : cfg.promptPayId;
    const rawAmt = req.query?.amount !== undefined && req.query?.amount !== '' ? Number(req.query.amount) : 0;
    const amount = Number.isFinite(rawAmt) && rawAmt >= 0 && rawAmt <= 100000 ? rawAmt : 0;
    const norm = normalizePromptPayId(rawId);
    if (!norm.valid) return fail(res, 400, norm.error);
    try {
      const payload = buildPromptPayPayload({ id: rawId, amount });
      const qrDataUrl = await QRCode.toDataURL(payload, { margin: 2, width: 320 });
      return res.json({ ok: true, payload, qrDataUrl, amount, promptPayId: norm.display, kind: norm.kind });
    } catch (err) {
      return fail(res, 400, err.message);
    }
  });

  app.get('/api/admin/health', requireAdmin, (req, res) => res.json({ ok: true, health: getHealthPayload() }));
  app.post('/api/admin/paper', requireAdmin, (req, res) => {
    const action = req.body?.action === 'set' ? 'set' : 'add';
    const rawAmt = Number(req.body?.amount);
    if (!Number.isFinite(rawAmt) || rawAmt < 0) return fail(res, 400, 'จำนวนแผ่นกระดาษต้องเป็นตัวเลข >= 0');
    const amt = Math.round(rawAmt);
    const cur = Math.max(0, Number(configManager.get().paperRemaining) || 0);
    const nextPaper = Math.max(0, Math.min(10000, action === 'set' ? amt : cur + amt));
    const patch = { paperRemaining: nextPaper };
    if (req.body?.paperLowThreshold !== undefined && req.body?.paperLowThreshold !== '') {
      patch.paperLowThreshold = Number(req.body.paperLowThreshold);
    }
    try {
      configManager.update(patch);
      wsHub.broadcast('SETTINGS_UPDATED', { settings: getSettingsPayload() });
      syncState(); syncDash();
      const cfg = configManager.get();
      return res.json({ ok: true, paperRemaining: cfg.paperRemaining, paperLowThreshold: cfg.paperLowThreshold, health: getHealthPayload() });
    } catch (err) { return fail(res, 400, err.message); }
  });
  app.get('/api/admin/storage', requireAdmin, (req, res) => res.json({ ok: true, ...storage.getDiskUsage() }));
  app.post('/api/admin/storage/cleanup', requireAdmin, (req, res) => {
    const olderThanDays = Math.max(0, Number(req.body?.olderThanDays) || 0);
    const result = storage.cleanupSessions(olderThanDays);
    const last = stateMachine.getSnapshot().lastCompletedSession;
    if (last && !storage.getSessionById(last.id)) stateMachine.setLastCompletedSession(storage.getLatestSession());
    syncDash();
    return res.json({ ok: true, ...result, usage: storage.getDiskUsage() });
  });

  app.get('/api/admin/analytics', requireAdmin, (req, res) => {
    const range = ['today', '7d', '30d', 'month', 'all'].includes(req.query.range) ? req.query.range : '7d';
    const { allRows, ...rest } = storage.getAnalytics(range);
    res.json({ ok: true, range, ...rest });
  });
  app.get('/api/admin/analytics/export', requireAdmin, (req, res) => {
    const range = ['today', '7d', '30d', 'month', 'all'].includes(req.query.range) ? req.query.range : '7d';
    const { allRows } = storage.getAnalytics(range);
    const csvCell = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const lines = ['วันที่,เวลา,รหัสรอบ,ตู้,ใบพิมพ์,รายรับ(บาท),ต้นทุน(บาท),กำไร(บาท),paymentMethod,กรอบรูป,ฟิลเตอร์'];
    for (const r of allRows) {
      const tm = new Date(r.createdAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
      const pm = allowedPaymentMethods.has(r.paymentMethod) ? r.paymentMethod : (Number(r.revenue) === 0 ? 'free' : 'cash');
      lines.push([r.date, tm, r.id, r.boothId, r.printCount, r.revenue, r.cost, r.profit, pm, r.frameName, r.filter].map(csvCell).join(','));
    }
    res.setHeader('Content-Disposition', `attachment; filename="baan-krob-analytics-${range}.csv"`);
    res.type('text/csv; charset=utf-8').send('\uFEFF' + lines.join('\r\n'));
  });

  app.get('/api/admin/shifts', requireAdmin, (req, res) => {
    res.json({ ok: true, current: storage.getCurrentShiftSummary(), shifts: storage.getShifts(req.query.limit) });
  });
  app.post('/api/admin/shifts/close', requireAdmin, (req, res) => {
    const rawOpen = req.body?.openingCash;
    const openVal = rawOpen !== undefined && rawOpen !== '' && rawOpen !== null ? Number(rawOpen) : 0;
    if (!Number.isFinite(openVal) || openVal < 0 || openVal > 1000000) {
      return fail(res, 400, 'เงินทอนเปิดกะต้องเป็นตัวเลข 0–1000000');
    }
    const rawActual = req.body?.actualCash;
    let actualVal = null;
    if (rawActual !== undefined && rawActual !== '' && rawActual !== null) {
      const n = Number(rawActual);
      if (!Number.isFinite(n) || n < 0 || n > 1000000) {
        return fail(res, 400, 'ยอดเงินสดนับจริงต้องเป็นตัวเลข 0–1000000');
      }
      actualVal = n;
    }
    const shift = storage.closeShift({ openingCash: openVal, actualCash: actualVal, note: req.body?.note });
    syncDash();
    return res.status(201).json({ ok: true, shift, current: storage.getCurrentShiftSummary(), shifts: storage.getShifts(30) });
  });

  const callPeer = async (peer, endpoint, method = 'GET', body = null) => {
    const res = await fetch(`${peer.url}${endpoint}`, {
      method,
      headers: { 'X-Pairing-Code': peer.pairingCode, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(2000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Peer HTTP ${res.status}`);
    return data;
  };

  app.get('/api/admin/peers', requireAdmin, async (req, res) => {
    const cfg = configManager.get(), selfStats = storage.getStats();
    const peers = await Promise.all(storage.getPeers().map(async (p) => {
      try { const st = await callPeer(p, '/api/pair/status'); return { id: p.id, url: p.url, boothId: st.boothId || p.boothId, boothName: st.boothName || p.boothName, online: true, ...st }; }
      catch (err) { return { id: p.id, url: p.url, boothId: p.boothId, boothName: p.boothName, online: false, error: err.message }; }
    }));
    const combinedToday = peers.reduce((acc, p) => {
      if (p.today) { acc.sessionsCount += p.today.sessionsCount || 0; acc.printsCount += p.today.printsCount || 0; acc.revenue += p.today.revenue || 0; acc.cost += p.today.cost || 0; acc.profit += p.today.profit || 0; }
      return acc;
    }, { ...selfStats.today });
    res.json({ ok: true, self: { boothId: cfg.boothId, boothName: cfg.boothName, pairingCode: cfg.pairingCode, lanUrl: getNet().lanUrl, state: stateMachine.getState(), kioskCount: wsHub.getKioskCount(), today: selfStats.today }, peers, combinedToday });
  });
  app.post('/api/admin/peers', requireAdmin, async (req, res) => {
    const rawUrl = String(req.body?.url || '').trim().replace(/\/+$/, ''), pairingCode = String(req.body?.pairingCode || '').trim();
    if (!/^https?:\/\/.+/.test(rawUrl) || !pairingCode) return fail(res, 400, 'กรุณากรอก URL (http://...) และรหัสจับคู่');
    try {
      const st = await callPeer({ url: rawUrl, pairingCode }, '/api/pair/status');
      if (st.boothId === configManager.get().boothId) return fail(res, 400, 'ไม่สามารถจับคู่กับตู้ตัวเองได้');
      const peer = storage.addPeer({ url: rawUrl, boothId: st.boothId, boothName: st.boothName || rawUrl, pairingCode });
      return res.status(201).json({ ok: true, peer: { id: peer.id, url: peer.url, boothId: peer.boothId, boothName: peer.boothName, online: true, ...st } });
    } catch (err) { return fail(res, 400, `เชื่อมต่อตู้ไม่ได้: ${err.message}`); }
  });
  app.delete('/api/admin/peers/:id', requireAdmin, (req, res) => {
    const removed = storage.removePeer(req.params.id);
    return removed ? res.json({ ok: true }) : fail(res, 404, 'ไม่พบตู้ที่ระบุ');
  });
  app.post('/api/admin/peers/:id/unlock', requireAdmin, async (req, res) => {
    const peer = storage.getPeers().find((p) => p.id === req.params.id);
    if (!peer) return fail(res, 404, 'ไม่พบตู้ที่ระบุ');
    try { res.json(await callPeer(peer, '/api/pair/unlock', 'POST', req.body || {})); } catch (err) { fail(res, 502, err.message); }
  });
  app.post('/api/admin/peers/:id/reset', requireAdmin, async (req, res) => {
    const peer = storage.getPeers().find((p) => p.id === req.params.id);
    if (!peer) return fail(res, 404, 'ไม่พบตู้ที่ระบุ');
    try { res.json(await callPeer(peer, '/api/pair/reset', 'POST', {})); } catch (err) { fail(res, 502, err.message); }
  });
  app.post('/api/admin/pairing/regenerate', requireAdmin, (req, res) => {
    const pairingCode = configManager.regeneratePairingCode();
    syncDash();
    res.json({ ok: true, pairingCode });
  });

  app.get('/api/admin/printers', requireAdmin, async (req, res) => {
    const cfg = configManager.get();
    const printers = typeof printer.listPrinters === 'function' ? await printer.listPrinters() : [];
    res.json({ ok: true, printers, selectedPrinter: cfg.printerName, printMode: cfg.printMode });
  });
  app.post('/api/admin/printers/test', requireAdmin, async (req, res) => {
    const calPath = path.join(configManager.get().dataDir, 'calibration-test.png');
    try { await compositor.generateCalibrationSheet(calPath); } catch (err) { return fail(res, 500, `สร้างไฟล์ทดสอบไม่สำเร็จ: ${err.message}`); }
    const r = await executePrint({ filePath: calPath, copies: 1, type: 'calibration', sessionId: 'calibration' });
    return r.ok ? res.json({ ok: true, job: r.job, printResult: r.printResult })
      : res.status(500).json({ ok: false, error: `พิมพ์ทดสอบไม่สำเร็จ: ${r.error}`, job: r.job, printResult: r.printResult });
  });
  app.get('/api/admin/print-jobs', requireAdmin, (req, res) => res.json({ ok: true, jobs: storage.getPrintJobs(req.query.limit) }));
  app.post('/api/admin/print-jobs/:jobId/retry', requireAdmin, async (req, res) => {
    const jobId = String(req.params.jobId || '');
    if (retryingJobs.has(jobId)) return fail(res, 409, 'กำลังส่งคำสั่งพิมพ์ซ้ำอยู่ กรุณารอสักครู่');
    const orig = storage.getPrintJobById(jobId);
    if (!orig) return fail(res, 404, 'ไม่พบประวัติการพิมพ์ที่ระบุ');
    const resolvedDataDir = path.resolve(configManager.get().dataDir);
    const resolvedFile = orig.filePath ? path.resolve(orig.filePath) : '';
    if (!resolvedFile || !resolvedFile.startsWith(resolvedDataDir + path.sep)) {
      return fail(res, 400, 'เส้นทางไฟล์สำหรับพิมพ์ซ้ำไม่ถูกต้อง');
    }
    if (!fs.existsSync(resolvedFile)) return fail(res, 404, 'ไม่พบไฟล์รูปภาพสำหรับพิมพ์ซ้ำ');
    retryingJobs.add(jobId);
    try {
      const copies = orig.copies || 1;
      const r = await executePrint({ filePath: resolvedFile, copies, type: orig.type, sessionId: orig.sessionId });
      if (!r.ok) return res.status(500).json({ ok: false, error: `สั่งพิมพ์ซ้ำไม่สำเร็จ: ${r.error}`, job: r.job, printResult: r.printResult });
      if (orig.sessionId && orig.type !== 'calibration') recordSessionPrint(orig.sessionId, copies);
      return res.json({ ok: true, job: r.job, printResult: r.printResult });
    } finally {
      retryingJobs.delete(jobId);
    }
  });

  app.get('/api/admin/cameras', requireAdmin, (req, res) => res.json({ ok: true, cameras: wsHub.getCameras() }));
  app.get('/api/admin/sessions', requireAdmin, (req, res) => {
    const rawLimit = req.query.limit !== undefined && req.query.limit !== '' ? Number(req.query.limit) : 24;
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 24;
    const rawOffset = req.query.offset !== undefined && req.query.offset !== '' ? Number(req.query.offset) : 0;
    const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
    const q = String(req.query.q || '').trim().toLowerCase();
    const pay = ['cash', 'transfer', 'free'].includes(req.query.pay) ? req.query.pay : '';
    let filtered = storage.getSessions();
    if (pay) filtered = filtered.filter((s) => (s.paymentMethod || (Number(s.revenue) === 0 ? 'free' : 'cash')) === pay);
    if (q) {
      filtered = filtered.filter((s) => [s.id, s.frameName, s.layout, s.filter].some((v) => String(v || '').toLowerCase().includes(q)));
    }
    const total = filtered.length;
    const slice = filtered.slice(offset, offset + limit);
    return res.json({ ok: true, sessions: slice, total, limit, offset, hasMore: offset + slice.length < total });
  });
  app.get('/api/admin/backup/download', requireAdmin, (req, res) => {
    const cfg = configManager.get();
    const zipBuf = buildBackupZip({ dataDir: cfg.dataDir, configPath: cfg.configPath, framesDir: storage.framesDir, storage });
    const stamp = storage.getLocalDateString();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="baan-krob-backup-${stamp}.zip"`);
    return res.send(zipBuf);
  });
  app.get('/api/admin/dashboard', requireAdmin, (req, res) => res.json(getDashboardPayload()));

  app.get('/api/admin/frames', requireAdmin, (req, res) => res.json({ frames: listFrames(false) }));
  app.post('/api/admin/frames', requireAdmin, multerWrap(uploadFrame.single('file')), async (req, res) => {
    if (!req.file?.buffer) return fail(res, 400, 'กรุณาเลือกไฟล์กรอบรูป PNG');
    const name = req.body?.name ? String(req.body.name).trim() : '', layout = req.body?.layout ? String(req.body.layout).trim() : '4-grid';
    if (!name) return fail(res, 400, 'กรุณาระบุชื่อกรอบรูป');
    if (!getLayout(layout)) return fail(res, 400, `รูปแบบเลย์เอาต์ต้องเป็นหนึ่งใน ${Object.keys(LAYOUTS).join(', ')}`);
    try {
      const v = await compositor.validateFramePng(req.file.buffer, layout);
      if (!v.valid) return fail(res, 400, v.error || 'ไฟล์ PNG ไม่ถูกต้อง');
      const id = `frame-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, filename = `${id}.png`, dest = path.join(storage.framesDir, filename);
      if (v.width === 1240 && v.height === 1748 && v.hasAlpha) fs.writeFileSync(dest, req.file.buffer);
      else await sharp(req.file.buffer).ensureAlpha().resize(1240, 1748, { fit: 'fill' }).png().toFile(dest);
      const frame = storage.addFrame({ id, name, layout, filename, url: `/media/frames/${filename}`, active: true, isStarter: false, createdAt: new Date().toISOString() });
      wsHub.broadcast('FRAMES_UPDATED', { frames: listFrames(false) });
      return res.status(201).json({ ok: true, frame, warning: v.warning || null });
    } catch (err) { return fail(res, 400, `ไม่สามารถอ่านไฟล์ภาพ PNG ได้: ${err.message}`); }
  });
  app.post('/api/admin/frames/reorder', requireAdmin, (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length) return fail(res, 400, 'กรุณาส่งลำดับ ID ของกรอบรูป');
    const frames = storage.reorderFrames(ids);
    wsHub.broadcast('FRAMES_UPDATED', { frames });
    return res.json({ ok: true, frames });
  });
  app.patch('/api/admin/frames/:id', requireAdmin, (req, res) => {
    const patch = {};
    if (req.body?.active !== undefined) patch.active = Boolean(req.body.active);
    if (req.body?.name !== undefined) {
      const trimmed = String(req.body.name).trim();
      if (!trimmed) return fail(res, 400, 'กรุณาระบุชื่อกรอบรูป');
      patch.name = trimmed;
    }
    if (req.body?.layout !== undefined) {
      if (!getLayout(req.body.layout)) return fail(res, 400, 'รูปแบบเลย์เอาต์ไม่ถูกต้อง');
      patch.layout = req.body.layout;
    }
    const updated = storage.updateFrame(req.params.id, patch);
    if (!updated) return fail(res, 404, 'ไม่พบกรอบรูปที่ต้องการแก้ไข');
    wsHub.broadcast('FRAMES_UPDATED', { frames: listFrames(false) });
    return res.json({ ok: true, frame: updated });
  });
  app.delete('/api/admin/frames/:id', requireAdmin, (req, res) => {
    const removed = storage.deleteFrame(req.params.id);
    if (!removed) return fail(res, 404, 'ไม่พบกรอบรูปที่ต้องการลบ');
    wsHub.broadcast('FRAMES_UPDATED', { frames: listFrames(false) });
    return res.json({ ok: true, deleted: removed });
  });
}

module.exports = { mountAdminRoutes };
