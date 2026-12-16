const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const sharp = require('sharp');
const { WebSocketServer, WebSocket } = require('ws');

const { createConfigManager, writeJsonAtomic } = require('./config');
const { LAYOUTS, FILTERS, getLayout, getFilter } = require('./layouts');
const { createStorage } = require('./storage');
const { createStateMachine } = require('./stateMachine');
const defaultPrinter = require('./printer');
const compositor = require('./compositor');

const ADMIN_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const SAFE_RE = /^[a-zA-Z0-9._-]+$/;
const isSafeSeg = (s) => typeof s === 'string' && s.length > 0 && SAFE_RE.test(s) && path.basename(s) === s;
const fail = (res, code, error) => res.status(code).json({ ok: false, error });
const sendErr = (res, err) => fail(res, err?.statusCode || 500, err?.message || 'เกิดข้อผิดพลาดภายในระบบ');
const multerWrap = (mw) => (req, res, next) => mw(req, res, (err) => (err ? fail(res, 400, `อัปโหลดไฟล์ไม่สำเร็จ: ${err.message}`) : next()));
const detectExt = (b, m = '') => (b?.[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) || m === 'image/png' ? '.png' : m === 'image/webp' ? '.webp' : '.jpg';

const escWifi = (v) => String(v || '').replace(/([\\;,:"])/g, '\\$1');
const buildWifiQr = (ssid, pass) => `WIFI:T:${pass ? 'WPA' : 'nopass'};S:${escWifi(ssid)};P:${escWifi(pass)};;`;

function safePath(baseDir, ...segs) {
  if (!segs.every(isSafeSeg)) return null;
  const base = path.resolve(baseDir), target = path.resolve(base, ...segs);
  return target.startsWith(base + path.sep) ? target : null;
}

function getLanIp(cfg) {
  if (cfg?.hostIp?.trim()) return cfg.hostIp.trim();
  const cands = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal || !a.address) continue;
      const p = a.address.split('.').map(Number);
      const prio = a.address.startsWith('192.168.') ? 1 : a.address.startsWith('10.') ? 2 : p[0] === 172 && p[1] >= 16 && p[1] <= 31 ? 3 : a.address.startsWith('169.254.') ? 99 : 10;
      cands.push({ ip: a.address, prio });
    }
  }
  cands.sort((a, b) => a.prio - b.prio);
  return cands[0]?.ip || '127.0.0.1';
}

function createApp(options = {}) {
  const projectRoot = options.projectRoot || path.resolve(__dirname, '..');
  const publicDir = options.publicDir || path.join(projectRoot, 'public');
  const starterFramesDir = options.starterFramesDir || path.join(projectRoot, 'data', 'frames');
  const printer = options.printer || defaultPrinter;
  const configManager = createConfigManager({ ...options, projectRoot });
  const storage = createStorage({ dataDir: configManager.get().dataDir, starterFramesDir });
  const tokenTtlMs = Number(options.adminTokenTtlMs) > 0 ? Number(options.adminTokenTtlMs) : ADMIN_TOKEN_TTL_MS;
  const tokensPath = path.join(configManager.get().dataDir, 'admin-tokens.json');
  const validTokens = new Map(), failedLogins = new Map();
  let kioskCameras = [];

  const pruneExpiredTokens = (now = Date.now()) => {
    let pruned = false;
    for (const [tok, exp] of validTokens.entries()) {
      if (!Number.isFinite(exp) || exp <= now) { validTokens.delete(tok); pruned = true; }
    }
    return pruned;
  };
  const saveTokens = () => {
    pruneExpiredTokens();
    try { writeJsonAtomic(tokensPath, Object.fromEntries(validTokens)); } catch (_) {}
  };
  const loadTokens = () => {
    if (!fs.existsSync(tokensPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(tokensPath, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      const entries = raw.tokens && typeof raw.tokens === 'object' ? Object.entries(raw.tokens) : Object.entries(raw);
      const now = Date.now();
      let hadExpired = false;
      for (const [tok, exp] of entries) {
        const expMs = Number(exp);
        if (typeof tok === 'string' && tok && Number.isFinite(expMs) && expMs > now) validTokens.set(tok, expMs);
        else hadExpired = true;
      }
      if (hadExpired) saveTokens();
    } catch (_) {}
  };
  loadTokens();

  const verifySecret = (expected, got) => {
    const exp = String(expected || ''), val = String(got ?? '');
    return Boolean(exp) && val.length === exp.length && crypto.timingSafeEqual(Buffer.from(val), Buffer.from(exp));
  };
  const verifyPin = (pin) => verifySecret(configManager.get().adminPin, pin);
  const extractToken = (req) => {
    const hdr = req.headers.authorization || '';
    return hdr.startsWith('Bearer ') ? hdr.slice(7).trim() : String(req.query?.token || '').trim();
  };
  const requireAdmin = (req, res, next) => {
    const token = extractToken(req);
    const exp = token ? validTokens.get(token) : undefined;
    if (!exp) return fail(res, 401, 'กรุณาเข้าสู่ระบบผู้ดูแล');
    if (exp <= Date.now()) {
      validTokens.delete(token);
      saveTokens();
      return fail(res, 401, 'กรุณาเข้าสู่ระบบผู้ดูแล');
    }
    return next();
  };
  const requirePairingCode = (req, res, next) => (verifySecret(configManager.get().pairingCode, req.headers['x-pairing-code']) ? next() : fail(res, 401, 'รหัสจับคู่ตู้ไม่ถูกต้อง'));
  const defaultPriceForCopies = (copies, cfg = configManager.get()) => (copies === 2 ? cfg.price2Copies : copies === 1 ? cfg.price1Copy : cfg.priceDigital);
  const ALLOWED_PAYMENT_METHODS = new Set(['cash', 'transfer', 'free']);
  const parseUnlockInput = (body = {}) => {
    const cfg = configManager.get(), copies = body.copies !== undefined ? Number(body.copies) : cfg.defaultCopies;
    let revenue = defaultPriceForCopies(copies, cfg);
    const hasPriceOverride = body.priceOverride !== undefined && body.priceOverride !== '' && body.priceOverride !== null;
    if (hasPriceOverride) {
      const ov = Number(body.priceOverride);
      if (!Number.isFinite(ov) || ov < 0 || ov > 100000) throw Object.assign(new Error('ราคาต้องเป็นตัวเลข 0–100000'), { statusCode: 400 });
      revenue = Math.round(ov);
    }
    let paymentMethod = revenue === 0 ? 'free' : 'cash';
    if (body.paymentMethod !== undefined && body.paymentMethod !== null && String(body.paymentMethod).trim() !== '') {
      const pm = String(body.paymentMethod).trim();
      if (!ALLOWED_PAYMENT_METHODS.has(pm)) {
        throw Object.assign(new Error('ช่องทางชำระเงินต้องเป็น cash, transfer หรือ free'), { statusCode: 400 });
      }
      paymentMethod = pm;
      if (pm === 'free' && !hasPriceOverride) revenue = 0;
    }
    return { copies, revenue, paymentMethod, idleTimeoutSeconds: cfg.idleTimeoutSeconds };
  };

  let server = null, wss = null;
  const getPort = () => server?.address?.()?.port || configManager.get().port;
  const getNet = () => {
    const lanIp = getLanIp(configManager.get()), port = getPort(), lanUrl = `http://${lanIp}:${port}`;
    return { lanIp, port, lanUrl, kioskUrl: lanUrl, adminUrl: `${lanUrl}/admin` };
  };
  const getKioskCount = () => (wss ? [...wss.clients].filter((c) => c.readyState === WebSocket.OPEN && c.role === 'kiosk').length : 0);
  const broadcast = (type, payload) => {
    if (!wss) return;
    const msg = JSON.stringify({ type, payload });
    for (const c of wss.clients) if (c.readyState === WebSocket.OPEN) c.send(msg);
  };
  const getSettingsPayload = () => configManager.getPublic();
  const getAdminSettingsPayload = () => configManager.getAdminSettings();
  const getPublicStatePayload = () => ({ ...stateMachine.getSnapshot(), ...getSettingsPayload(), lanUrl: getNet().lanUrl, kioskCount: getKioskCount() });
  const getHealthPayload = () => {
    const cfg = configManager.get(), disk = storage.getDiskUsage();
    const paperRemaining = Math.max(0, Number(cfg.paperRemaining) || 0);
    const paperLowThreshold = Math.max(0, Number(cfg.paperLowThreshold) || 0);
    const freeDiskMB = disk.freeDiskMB !== undefined ? disk.freeDiskMB : null;
    const diskWarnMB = Math.max(50, Number(cfg.diskWarnMB) || 500);
    return {
      isDefaultPin: cfg.adminPin === '1234',
      paperRemaining,
      paperLowThreshold,
      paperLow: paperRemaining <= paperLowThreshold,
      freeDiskMB,
      diskWarnMB,
      diskLow: freeDiskMB !== null && freeDiskMB <= diskWarnMB,
      sessionsMB: disk.totalMB,
      platform: process.platform,
      nodeVersion: process.versions.node
    };
  };
  const deductPaper = (copies) => {
    const n = Math.max(0, Math.round(Number(copies) || 0));
    if (n <= 0) return;
    const cur = Math.max(0, Number(configManager.get().paperRemaining) || 0);
    const next = Math.max(0, cur - n);
    if (next !== cur) {
      configManager.update({ paperRemaining: next });
      broadcast('SETTINGS_UPDATED', { settings: getSettingsPayload() });
    }
  };
  const getDashboardPayload = () => {
    const net = getNet(), stats = storage.getStats(), sessions = storage.getSessions();
    return {
      today: stats.today, totals: stats.totals, sessions, sessionsTotal: sessions.length,
      kioskCameras: kioskCameras.map((c) => ({ ...c })),
      network: { lanIp: net.lanIp, port: net.port, kioskUrl: net.kioskUrl, adminUrl: net.adminUrl },
      settings: getAdminSettingsPayload(),
      health: getHealthPayload()
    };
  };
  const syncState = () => broadcast('STATE_SYNC', getPublicStatePayload());
  const syncDash = () => broadcast('DASHBOARD_UPDATED', getDashboardPayload());
  const listFrames = (activeOnly) => { if (storage.getFrames().length === 0) storage.seedStarterFrames(); return storage.getFrames({ activeOnly }); };

  const stateMachine = createStateMachine({ onAutoLock: syncState, onIdleTimeout: syncState });
  const latest = storage.getLatestSession();
  if (latest) stateMachine.setLastCompletedSession(latest);

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  const uploadPhotos = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 160 } });
  const uploadFrame = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } });

  app.get('/', (req, res) => res.sendFile(path.join(publicDir, 'index.html')));
  app.get('/admin', (req, res) => res.sendFile(path.join(publicDir, 'admin.html')));
  app.get('/download/:sessionId', (req, res) => res.sendFile(path.join(publicDir, 'download.html')));
  const serveSafe = (dir, missingMsg, segs, res) => {
    const fp = safePath(dir, ...segs);
    if (!fp) return fail(res, 400, 'ชื่อไฟล์ไม่ถูกต้อง');
    return fs.existsSync(fp) ? res.sendFile(fp) : fail(res, 404, missingMsg);
  };
  app.get('/media/frames/:filename', (req, res) => serveSafe(storage.framesDir, 'ไม่พบไฟล์กรอบรูป', [req.params.filename], res));
  app.get('/media/sessions/:sessionId/:filename', (req, res) => serveSafe(storage.sessionsDir, 'ไม่พบไฟล์รูปภาพ', [req.params.sessionId, req.params.filename], res));
  app.use(express.static(publicDir));

  app.get('/api/health', (req, res) => {
    const net = getNet();
    res.json({ ok: true, state: stateMachine.getState(), lanIp: net.lanIp, port: net.port, printMode: configManager.get().printMode });
  });
  app.get('/api/state', (req, res) => res.json(getPublicStatePayload()));
  app.get('/api/layouts', (req, res) => res.json({ layouts: LAYOUTS, filters: FILTERS }));
  app.get('/api/frames', (req, res) => res.json({ frames: listFrames(req.query.active === 'true' || req.query.active === '1') }));
  app.post('/api/sessions/:id/capturing', (req, res) => {
    try { const session = stateMachine.startCapturing(req.params.id); syncState(); res.json({ ok: true, state: stateMachine.getState(), session }); }
    catch (err) { sendErr(res, err); }
  });
  app.post('/api/sessions/:id/heartbeat', (req, res) => {
    try { stateMachine.touch(req.params.id); res.json({ ok: true }); } catch (err) { sendErr(res, err); }
  });

  const ensureCanComplete = (req, res, next) => {
    const snap = stateMachine.getSnapshot();
    if (snap.state !== stateMachine.STATES.UNLOCKED && snap.state !== stateMachine.STATES.CAPTURING) {
      return fail(res, 409, `ไม่สามารถบันทึกรอบถ่ายได้ในสถานะ ${snap.state}`);
    }
    return snap.activeSession?.id === req.params.id ? next() : fail(res, 403, 'รหัสรอบถ่ายไม่ตรงกับรอบที่เปิดอยู่');
  };

  async function executePrint({ filePath, copies, type, sessionId }) {
    const cfg = configManager.get();
    try {
      const printResult = await printer.printImage({ filePath, copies, printMode: cfg.printMode, printerName: cfg.printerName, dataDir: cfg.dataDir, sessionId });
      const job = storage.addPrintJob({ sessionId, type, filePath, copies, mode: cfg.printMode, printerName: cfg.printerName, status: cfg.printMode === 'mock' ? 'mock' : 'sent' });
      if (printResult?.printed && printResult.mode === 'live') deductPaper(copies);
      return { ok: true, job, printResult };
    } catch (err) {
      const job = storage.addPrintJob({ sessionId, type, filePath, copies, mode: cfg.printMode, printerName: cfg.printerName, status: 'failed', error: err.message });
      return { ok: false, error: err.message, job, printResult: { printed: false, failed: true, mode: cfg.printMode, copies, error: err.message } };
    }
  }

  function recordSessionPrint(sessionId, copies) {
    const updated = storage.incrementPrints(sessionId, copies, configManager.get().costPerPrint);
    if (updated && stateMachine.getSnapshot().lastCompletedSession?.id === sessionId) stateMachine.setLastCompletedSession(updated);
    syncDash();
    return updated;
  }

  app.post('/api/sessions/:id/complete', ensureCanComplete, multerWrap(uploadPhotos.fields([{ name: 'photos', maxCount: 6 }, { name: 'clips', maxCount: 150 }])), async (req, res) => {
    const sessionId = req.params.id, files = Array.isArray(req.files?.photos) ? req.files.photos : [];
    const frameId = req.body.frameId ? String(req.body.frameId).trim() : '';
    let frame = frameId ? storage.getFrameById(frameId) : null;
    if (frameId && !frame) return fail(res, 400, 'ไม่พบกรอบรูปที่เลือก');
    const layoutId = (req.body.layout ? String(req.body.layout).trim() : '') || frame?.layout || '4-grid';
    const layout = getLayout(layoutId);
    if (!layout) return fail(res, 400, 'รูปแบบเลย์เอาต์ไม่ถูกต้อง');
    const expectedCount = layout.photoCount || 4;
    if (files.length !== expectedCount || files.some((f) => !f.buffer?.length)) {
      return fail(res, 400, `กรุณาถ่ายภาพให้ครบ ${expectedCount} ช็อต`);
    }
    if (!frame) frame = storage.getFrames({ activeOnly: true }).find((f) => f.layout === layoutId) || null;
    const filterId = getFilter(req.body.filter ? String(req.body.filter).trim() : 'natural').id;

    const clipFiles = Array.isArray(req.files?.clips) ? req.files.clips : [];
    const shotClips = [];
    if (clipFiles.length > 0) {
      let counts = null;
      if (req.body.clipCounts) {
        try {
          const parsed = JSON.parse(String(req.body.clipCounts));
          if (Array.isArray(parsed)) counts = parsed.map((n) => Math.max(0, Math.floor(Number(n) || 0)));
        } catch (_) {}
      }
      if (counts && counts.length > 0) {
        let offset = 0;
        for (let i = 0; i < expectedCount; i += 1) {
          const c = counts[i] || 0;
          shotClips.push(c > 0 ? clipFiles.slice(offset, offset + c).map((f) => f.buffer).filter((b) => b?.length) : []);
          offset += c;
        }
      } else {
        const perShot = Math.max(1, Math.floor(clipFiles.length / expectedCount));
        let offset = 0;
        for (let i = 0; i < expectedCount; i += 1) {
          const end = i === expectedCount - 1 ? clipFiles.length : offset + perShot;
          shotClips.push(clipFiles.slice(offset, end).map((f) => f.buffer).filter((b) => b?.length));
          offset = end;
        }
      }
    }
    const hasShotClips = shotClips.some((arr) => arr.length > 0);

    let activeSession;
    try { activeSession = stateMachine.startProcessing(sessionId); syncState(); } catch (err) { return sendErr(res, err); }
    const cfg = configManager.get(), net = getNet(), sessionDir = safePath(storage.sessionsDir, sessionId);
    if (!sessionDir) { stateMachine.abortProcessing(sessionId); return fail(res, 400, 'รหัสรอบถ่ายไม่ถูกต้อง'); }

    const photoPath = path.join(sessionDir, 'photo.png'), gifPath = path.join(sessionDir, 'animation.gif'), thumbPath = path.join(sessionDir, 'thumb.jpg');
    const rawFilenames = [], rawPaths = [];
    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      for (let i = 0; i < files.length; i += 1) {
        const rawName = `raw-${i + 1}${detectExt(files[i].buffer, files[i].mimetype)}`, rp = path.join(sessionDir, rawName);
        fs.writeFileSync(rp, files[i].buffer);
        rawFilenames.push(rawName); rawPaths.push(rp);
      }
      const fp = frame ? path.join(storage.framesDir, frame.filename) : null;
      const validFramePath = fp && fs.existsSync(fp) ? fp : null;
      const filterTuning = { brightness: cfg.filterBrightness, contrast: cfg.filterContrast, saturation: cfg.filterSaturation };
      await compositor.compositeA6({ photos: rawPaths, layoutId, filterId, filterTuning, stampDate: cfg.stampDate !== false, framePath: validFramePath, outputPath: photoPath });
      if (cfg.gifEnabled !== false) {
        if (hasShotClips) {
          await compositor.generateFramedLiveGif({
            shotClips,
            photos: rawPaths,
            layoutId,
            filterId,
            filterTuning,
            stampDate: cfg.stampDate !== false,
            framePath: validFramePath,
            outputPath: gifPath,
            width: cfg.gifWidth || 480,
            frameDelayMs: 75,
            holdDelayMs: 900
          });
        } else {
          await compositor.generateGif({ photos: rawPaths, filterId, filterTuning, outputPath: gifPath, width: cfg.gifWidth || 400, delayMs: cfg.gifDelayMs || 650 });
        }
      }
      await compositor.generateThumbnail({ inputPath: photoPath, outputPath: thumbPath, width: 320 });
    } catch (err) {
      try { stateMachine.abortProcessing(sessionId); } catch (_) {}
      syncState();
      return fail(res, 500, `ประมวลผลรูปภาพไม่สำเร็จ: ${err.message}`);
    }

    const downloadUrl = `http://${net.lanIp}:${net.port}/download/${sessionId}`;
    const qrDataUrl = await QRCode.toDataURL(downloadUrl, { margin: 2, width: 320 });
    const wifiQrDataUrl = cfg.wifiSsid ? await QRCode.toDataURL(buildWifiQr(cfg.wifiSsid, cfg.wifiPassword), { margin: 2, width: 240 }) : null;
    let finalPrint;
    if (activeSession.copies > 0) {
      const pr = await executePrint({ filePath: photoPath, copies: activeSession.copies, type: 'session', sessionId });
      finalPrint = pr.ok ? pr.printResult : { ...pr.printResult, message: 'บันทึกภาพแล้ว แต่สั่งพิมพ์ไม่สำเร็จ' };
    } else {
      finalPrint = await printer.printImage({ filePath: photoPath, copies: 0, printMode: cfg.printMode, printerName: cfg.printerName, dataDir: cfg.dataDir, sessionId });
    }

    const printCount = finalPrint.printed ? activeSession.copies : 0;
    const revenue = activeSession.revenue !== undefined ? activeSession.revenue : defaultPriceForCopies(activeSession.copies, cfg);
    const paymentMethod = ALLOWED_PAYMENT_METHODS.has(activeSession.paymentMethod) ? activeSession.paymentMethod : (revenue === 0 ? 'free' : 'cash');
    const cost = printCount * (Number(cfg.costPerPrint) || 0);
    const sessionRecord = {
      id: sessionId, boothId: cfg.boothId, createdAt: activeSession.createdAt, completedAt: new Date().toISOString(),
      layout: layoutId, filter: filterId, frameId: frame?.id || null, frameName: frame?.name || 'ไม่ใช้กรอบ',
      copiesRequested: activeSession.copies, printCount, revenue, cost, profit: revenue - cost, paymentMethod, printMode: cfg.printMode,
      photoUrl: `/media/sessions/${sessionId}/photo.png`, gifUrl: cfg.gifEnabled !== false ? `/media/sessions/${sessionId}/animation.gif` : null,
      thumbUrl: `/media/sessions/${sessionId}/thumb.jpg`, rawFilenames,
      rawUrls: rawFilenames.map((n) => `/media/sessions/${sessionId}/${n}`), qrDataUrl, downloadUrl,
      wifiSsid: cfg.wifiSsid || '', wifiQrDataUrl
    };
    const savedSession = storage.addSession(sessionRecord);
    stateMachine.finishResult(sessionId, cfg.autoLockSeconds, savedSession);
    syncState(); syncDash();
    return res.json({ ok: true, session: savedSession, printResult: finalPrint, autoLockSeconds: cfg.autoLockSeconds });
  });

  app.post('/api/sessions/:id/finish', (req, res) => {
    try { stateMachine.completeToStandby(req.params.id); syncState(); res.json({ ok: true, state: stateMachine.getState() }); }
    catch (err) { sendErr(res, err); }
  });
  app.get('/api/sessions/:id/public', (req, res) => {
    const s = storage.getSessionById(req.params.id);
    if (!s) return fail(res, 404, 'ไม่พบข้อมูลรูปภาพของรอบนี้');
    return res.json({
      id: s.id, createdAt: s.createdAt, layout: s.layout, filter: s.filter, frameName: s.frameName,
      photoUrl: s.photoUrl, gifUrl: s.gifUrl, rawUrls: s.rawUrls, qrDataUrl: s.qrDataUrl,
      downloadUrl: s.downloadUrl, wifiSsid: s.wifiSsid || '', wifiQrDataUrl: s.wifiQrDataUrl || null,
      shopName: configManager.get().shopName
    });
  });
  app.get('/api/sessions/:id/download/:type', (req, res) => {
    if (!isSafeSeg(req.params.id)) return fail(res, 400, 'รหัสรอบถ่ายไม่ถูกต้อง');
    const s = storage.getSessionById(req.params.id);
    if (!s) return fail(res, 404, 'ไม่พบรอบถ่ายที่ต้องการดาวน์โหลด');
    const t = req.params.type;
    let target = null, dlName = null;
    if (t === 'photo') { target = 'photo.png'; dlName = `baan-krob-${s.id}.png`; }
    else if (t === 'gif') { target = 'animation.gif'; dlName = `baan-krob-${s.id}.gif`; }
    else if (/^raw[1-6]$/.test(t)) {
      const i = Number(t.slice(3)) - 1;
      target = Array.isArray(s.rawFilenames) ? s.rawFilenames[i] : null;
      if (target) dlName = `baan-krob-${s.id}-shot${i + 1}${path.extname(target) || '.jpg'}`;
    } else return fail(res, 400, 'ประเภทไฟล์ไม่ถูกต้อง');
    const fp = target ? safePath(storage.sessionsDir, s.id, target) : null;
    return fp && fs.existsSync(fp) ? res.download(fp, dlName) : fail(res, 404, 'ไม่พบไฟล์สำหรับดาวน์โหลด');
  });

  app.post('/api/admin/login', (req, res) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown', now = Date.now();
    const recent = (failedLogins.get(ip) || []).filter((ts) => now - ts < 60_000);
    if (recent.length >= 10) { failedLogins.set(ip, recent); return fail(res, 429, 'ลองผิดเกินกำหนด กรุณารอ 1 นาที'); }
    if (!verifyPin(req.body?.pin)) { recent.push(now); failedLogins.set(ip, recent); return fail(res, 401, 'รหัส PIN ไม่ถูกต้อง'); }
    failedLogins.delete(ip);
    const token = crypto.randomBytes(32).toString('hex');
    validTokens.set(token, Date.now() + tokenTtlMs);
    saveTokens();
    return res.json({ ok: true, token });
  });
  app.post('/api/admin/logout', requireAdmin, (req, res) => {
    const token = extractToken(req);
    if (token) validTokens.delete(token);
    saveTokens();
    return res.json({ ok: true });
  });
  app.get('/api/admin/verify', requireAdmin, (req, res) => res.json({ ok: true }));
  app.post('/api/admin/unlock', requireAdmin, (req, res) => {
    try {
      const session = stateMachine.unlock(parseUnlockInput(req.body || {}));
      broadcast('UNLOCKED', { session, state: stateMachine.getState() }); syncState();
      res.json({ ok: true, state: stateMachine.getState(), session });
    } catch (err) { sendErr(res, err); }
  });
  app.get('/api/pair/status', requirePairingCode, (req, res) => {
    const cfg = configManager.get(), stats = storage.getStats();
    res.json({ ok: true, boothId: cfg.boothId, boothName: cfg.boothName, state: stateMachine.getState(), kioskCount: getKioskCount(), printMode: cfg.printMode, today: stats.today, totals: stats.totals });
  });
  app.post('/api/pair/unlock', requirePairingCode, (req, res) => {
    try {
      const session = stateMachine.unlock(parseUnlockInput(req.body || {}));
      broadcast('UNLOCKED', { session, state: stateMachine.getState() }); syncState();
      res.json({ ok: true, state: stateMachine.getState(), session });
    } catch (err) { sendErr(res, err); }
  });
  app.post('/api/pair/reset', requirePairingCode, (req, res) => {
    stateMachine.forceReset();
    broadcast('FORCE_RESET', { state: stateMachine.getState() }); syncState();
    res.json({ ok: true, state: stateMachine.getState() });
  });
  app.post('/api/admin/reset', requireAdmin, (req, res) => {
    stateMachine.forceReset();
    broadcast('FORCE_RESET', { state: stateMachine.getState() }); syncState();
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
      broadcast('SETTINGS_UPDATED', { settings: getSettingsPayload() }); syncState(); syncDash();
      res.json({ ok: true, settings: getAdminSettingsPayload() });
    } catch (err) { fail(res, 400, err.message); }
  });
  app.post('/api/admin/pin', requireAdmin, (req, res) => {
    const { currentPin, newPin } = req.body || {};
    if (!verifyPin(currentPin)) return fail(res, 401, 'รหัส PIN ปัจจุบันไม่ถูกต้อง');
    try {
      configManager.setPin(newPin);
      const caller = extractToken(req);
      for (const tok of [...validTokens.keys()]) if (tok !== caller) validTokens.delete(tok);
      saveTokens();
      return res.json({ ok: true });
    } catch (err) { return fail(res, 400, err.message); }
  });
  app.post('/api/admin/settings/reset', requireAdmin, (req, res) => {
    configManager.resetDefaults();
    broadcast('SETTINGS_UPDATED', { settings: getSettingsPayload() }); syncState(); syncDash();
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
      broadcast('SETTINGS_UPDATED', { settings: getSettingsPayload() }); syncState(); syncDash();
      return res.json({ ok: true, settings: getAdminSettingsPayload() });
    } catch (err) { return fail(res, 400, err.message); }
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
      broadcast('SETTINGS_UPDATED', { settings: getSettingsPayload() });
      syncState();
      syncDash();
      const cfg = configManager.get();
      return res.json({ ok: true, paperRemaining: cfg.paperRemaining, paperLowThreshold: cfg.paperLowThreshold, health: getHealthPayload() });
    } catch (err) {
      return fail(res, 400, err.message);
    }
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
    const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = ['วันที่,เวลา,รหัสรอบ,ตู้,ใบพิมพ์,รายรับ(บาท),ต้นทุน(บาท),กำไร(บาท),paymentMethod,กรอบรูป,ฟิลเตอร์'];
    for (const r of allRows) {
      const tm = new Date(r.createdAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
      const pm = ALLOWED_PAYMENT_METHODS.has(r.paymentMethod) ? r.paymentMethod : (Number(r.revenue) === 0 ? 'free' : 'cash');
      lines.push([r.date, tm, r.id, r.boothId, r.printCount, r.revenue, r.cost, r.profit, pm, r.frameName, r.filter].map(csvCell).join(','));
    }
    res.setHeader('Content-Disposition', `attachment; filename="baan-krob-analytics-${range}.csv"`);
    res.type('text/csv; charset=utf-8').send('\uFEFF' + lines.join('\r\n'));
  });
  const callPeer = async (peer, endpoint, method = 'GET', body = null) => {
    const res = await fetch(`${peer.url}${endpoint}`, {
      method, headers: { 'X-Pairing-Code': peer.pairingCode, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(2000)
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
    res.json({ ok: true, self: { boothId: cfg.boothId, boothName: cfg.boothName, pairingCode: cfg.pairingCode, lanUrl: getNet().lanUrl, state: stateMachine.getState(), kioskCount: getKioskCount(), today: selfStats.today }, peers, combinedToday });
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
    const orig = storage.getPrintJobById(req.params.jobId);
    if (!orig) return fail(res, 404, 'ไม่พบประวัติการพิมพ์ที่ระบุ');
    if (!orig.filePath || !fs.existsSync(orig.filePath)) return fail(res, 404, 'ไม่พบไฟล์รูปภาพสำหรับพิมพ์ซ้ำ');
    const copies = orig.copies || 1;
    const r = await executePrint({ filePath: orig.filePath, copies, type: orig.type, sessionId: orig.sessionId });
    if (!r.ok) return res.status(500).json({ ok: false, error: `สั่งพิมพ์ซ้ำไม่สำเร็จ: ${r.error}`, job: r.job, printResult: r.printResult });
    if (orig.sessionId && orig.type !== 'calibration') recordSessionPrint(orig.sessionId, copies);
    return res.json({ ok: true, job: r.job, printResult: r.printResult });
  });
  app.get('/api/admin/cameras', requireAdmin, (req, res) => res.json({ ok: true, cameras: kioskCameras.map((c) => ({ ...c })) }));
  app.get('/api/admin/sessions', requireAdmin, (req, res) => {
    const rawLimit = req.query.limit !== undefined && req.query.limit !== '' ? Number(req.query.limit) : 24;
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 24;
    const rawOffset = req.query.offset !== undefined && req.query.offset !== '' ? Number(req.query.offset) : 0;
    const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
    const all = storage.getSessions();
    const total = all.length;
    const slice = all.slice(offset, offset + limit);
    return res.json({ ok: true, sessions: slice, total, limit, offset, hasMore: offset + slice.length < total });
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
      broadcast('FRAMES_UPDATED', { frames: listFrames(false) });
      return res.status(201).json({ ok: true, frame, warning: v.warning || null });
    } catch (err) { return fail(res, 400, `ไม่สามารถอ่านไฟล์ภาพ PNG ได้: ${err.message}`); }
  });
  app.patch('/api/admin/frames/:id', requireAdmin, (req, res) => {
    const patch = {};
    if (req.body?.active !== undefined) patch.active = Boolean(req.body.active);
    if (req.body?.name !== undefined) patch.name = String(req.body.name).trim();
    if (req.body?.layout !== undefined) {
      if (!getLayout(req.body.layout)) return fail(res, 400, 'รูปแบบเลย์เอาต์ไม่ถูกต้อง');
      patch.layout = req.body.layout;
    }
    const updated = storage.updateFrame(req.params.id, patch);
    if (!updated) return fail(res, 404, 'ไม่พบกรอบรูปที่ต้องการแก้ไข');
    broadcast('FRAMES_UPDATED', { frames: listFrames(false) });
    return res.json({ ok: true, frame: updated });
  });
  app.delete('/api/admin/frames/:id', requireAdmin, (req, res) => {
    const removed = storage.deleteFrame(req.params.id);
    if (!removed) return fail(res, 404, 'ไม่พบกรอบรูปที่ต้องการลบ');
    broadcast('FRAMES_UPDATED', { frames: listFrames(false) });
    return res.json({ ok: true, deleted: removed });
  });

  app.use((err, req, res, next) => (err ? fail(res, 500, err.message || 'เกิดข้อผิดพลาด') : next()));

  const sanitizeCameras = (raw) => {
    if (!Array.isArray(raw)) return [];
    const out = [], seen = new Set();
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const deviceId = String(item.deviceId ?? '').trim();
      if (!deviceId || seen.has(deviceId)) continue;
      seen.add(deviceId);
      const label = String(item.label ?? '').trim() || `Camera ${out.length + 1}`;
      out.push({ deviceId, label });
      if (out.length >= 20) break;
    }
    return out;
  };

  server = http.createServer(app);
  wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws, req) => {
    ws.role = new URL(req.url || '/ws', 'http://localhost').searchParams.get('role') === 'admin' ? 'admin' : 'kiosk';
    ws.send(JSON.stringify({ type: 'STATE_SYNC', payload: getPublicStatePayload() }));
    broadcast('KIOSK_STATUS', { kioskCount: getKioskCount() });
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg?.type === 'PING') ws.send(JSON.stringify({ type: 'PONG', timestamp: Date.now() }));
        else if (msg?.type === 'KIOSK_CAMERAS') {
          kioskCameras = sanitizeCameras(msg.payload?.cameras);
          broadcast('KIOSK_CAMERAS', { cameras: kioskCameras.map((c) => ({ ...c })) });
        }
      } catch (_) {}
    });
    ws.on('close', () => broadcast('KIOSK_STATUS', { kioskCount: getKioskCount() }));
  });

  return {
    app, server, wss, configManager, storage, stateMachine, getNetworkInfo: getNet, getPublicStatePayload,
    async start(portOverride) {
      const p = portOverride !== undefined ? portOverride : configManager.get().port;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(p, '0.0.0.0', () => { server.removeListener('error', reject); resolve(); });
      });
      return getNet();
    },
    async close() {
      stateMachine.dispose();
      for (const c of wss.clients) try { c.terminate(); } catch (_) {}
      await new Promise((resolve) => wss.close(resolve));
      if (server.listening) await new Promise((resolve) => server.close(resolve));
    }
  };
}

if (require.main === module) {
  const inst = createApp();
  const pidPath = path.join(inst.configManager.get().dataDir, 'server.pid');
  const removePid = () => { try { if (fs.existsSync(pidPath)) fs.unlinkSync(pidPath); } catch (_) {} };
  inst.start().then((net) => {
    try {
      fs.mkdirSync(path.dirname(pidPath), { recursive: true });
      fs.writeFileSync(pidPath, String(process.pid), 'utf8');
    } catch (_) {}
    console.log(`Baan Krob Photo Booth listening on http://localhost:${net.port}`);
    console.log(`Kiosk URL: ${net.kioskUrl} | Admin URL: ${net.adminUrl} | Print mode: ${inst.configManager.get().printMode}`);
  }).catch((err) => { console.error('Failed to start server:', err); process.exit(1); });
  const shutdown = async () => { removePid(); try { await inst.close(); } finally { process.exit(0); } };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
