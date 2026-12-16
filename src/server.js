const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');

const { createConfigManager } = require('./config');
const { createStorage } = require('./storage');
const { createStateMachine } = require('./stateMachine');
const { createCompositorPool } = require('./compositorPool');
const { createAuthManager } = require('./authManager');
const { createWsHub } = require('./wsHub');
const { detectFfmpeg, getCachedFfmpeg } = require('./videoEncoder');
const { createRotatingSnapshot, buildBackupZip } = require('./backup');
const { buildZipBuffer } = require('./zipBuilder');
const { mountKioskRoutes } = require('./routes/kiosk');
const { mountAdminRoutes } = require('./routes/admin');
const defaultPrinter = require('./printer');

const SAFE_RE = /^[a-zA-Z0-9._-]+$/;
const ALLOWED_PAYMENT_METHODS = new Set(['cash', 'transfer', 'free']);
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
  const compositor = options.compositor || createCompositorPool({ useWorker: options.useWorker !== false });
  const applyCompositorMemoryProfile = () => {
    const lowRam = configManager.get().lowRamMode !== false;
    if (typeof compositor.configureMemoryProfile === 'function') {
      Promise.resolve(compositor.configureMemoryProfile(lowRam)).catch(() => {});
    }
  };
  applyCompositorMemoryProfile();
  detectFfmpeg().catch(() => {});
  const authManager = createAuthManager({ configManager, dataDir: configManager.get().dataDir, adminTokenTtlMs: options.adminTokenTtlMs });

  const defaultPriceForCopies = (copies, cfg = configManager.get()) => {
    const n = Math.max(0, Math.round(Number(copies) || 0));
    if (n === 0) return cfg.priceDigital;
    if (n === 1) return cfg.price1Copy;
    if (n === 2) return cfg.price2Copies;
    const extraUnit = Math.max(0, (cfg.price2Copies - cfg.price1Copy) || Math.round(cfg.price1Copy / 2));
    return cfg.price2Copies + (n - 2) * extraUnit;
  };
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
      if (pm === 'free') {
        if (hasPriceOverride && revenue > 0) {
          throw Object.assign(new Error('ช่องทางฟรีต้องมีราคา 0 บาท'), { statusCode: 400 });
        }
        revenue = 0;
      }
    }
    return { copies, revenue, paymentMethod, idleTimeoutSeconds: cfg.idleTimeoutSeconds };
  };

  let server = null;
  let wsHub = null;
  const getPort = () => server?.address?.()?.port || configManager.get().port;
  const getNet = () => {
    const lanIp = getLanIp(configManager.get()), port = getPort(), lanUrl = `http://${lanIp}:${port}`;
    return { lanIp, port, lanUrl, kioskUrl: lanUrl, adminUrl: `${lanUrl}/admin` };
  };
  const getSettingsPayload = () => configManager.getPublic();
  const getAdminSettingsPayload = () => configManager.getAdminSettings();
  const getHealthPayload = () => {
    const cfg = configManager.get(), disk = storage.getDiskUsage();
    const paperRemaining = Math.max(0, Number(cfg.paperRemaining) || 0);
    const paperLowThreshold = Math.max(0, Number(cfg.paperLowThreshold) || 0);
    const freeDiskMB = disk.freeDiskMB !== undefined ? disk.freeDiskMB : null;
    const diskWarnMB = Math.max(50, Number(cfg.diskWarnMB) || 500);
    const ffmpegInfo = getCachedFfmpeg();
    return {
      isDefaultPin: authManager.verifyPin('1234'),
      paperRemaining,
      paperLowThreshold,
      paperLow: paperRemaining <= paperLowThreshold,
      freeDiskMB,
      diskWarnMB,
      diskLow: freeDiskMB !== null && freeDiskMB <= diskWarnMB,
      sessionsMB: disk.totalMB,
      lowRamMode: cfg.lowRamMode !== false,
      totalRamMB: Math.round(os.totalmem() / 1048576),
      rssMB: Math.round(process.memoryUsage().rss / 1048576),
      ffmpegAvailable: Boolean(ffmpegInfo && ffmpegInfo.available),
      appVersion: '8.5',
      platform: process.platform,
      nodeVersion: process.versions.node
    };
  };
  const getPublicStatePayload = () => ({
    ...stateMachine.getSnapshot(), ...getSettingsPayload(),
    lanUrl: getNet().lanUrl, kioskCount: wsHub ? wsHub.getKioskCount() : 0
  });
  const getDashboardPayload = () => {
    const net = getNet(), stats = storage.getStats(), sessions = storage.getSessions();
    return {
      today: stats.today, totals: stats.totals, sessions, sessionsTotal: sessions.length,
      kioskCameras: wsHub ? wsHub.getCameras() : [],
      network: { lanIp: net.lanIp, port: net.port, kioskUrl: net.kioskUrl, adminUrl: net.adminUrl },
      settings: getAdminSettingsPayload(),
      health: getHealthPayload()
    };
  };
  const syncState = () => wsHub && wsHub.broadcast('STATE_SYNC', getPublicStatePayload());
  const syncDash = () => {
    if (!wsHub) return;
    const dash = getDashboardPayload();
    if (dash.settings) {
      const safeSettings = { ...dash.settings };
      delete safeSettings.pairingCode;
      delete safeSettings.wifiPassword;
      delete safeSettings.promptPayId;
      dash.settings = safeSettings;
    }
    wsHub.broadcast('DASHBOARD_UPDATED', dash, { role: 'admin' });
  };
  const listFrames = (activeOnly) => { if (storage.getFrames().length === 0) storage.seedStarterFrames(); return storage.getFrames({ activeOnly }); };

  const deductPaper = (copies) => {
    const n = Math.max(0, Math.round(Number(copies) || 0));
    if (n <= 0) return;
    const cur = Math.max(0, Number(configManager.get().paperRemaining) || 0);
    const next = Math.max(0, cur - n);
    if (next !== cur) {
      configManager.update({ paperRemaining: next });
      wsHub && wsHub.broadcast('SETTINGS_UPDATED', { settings: getSettingsPayload() });
    }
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

  const stateMachine = createStateMachine({ onAutoLock: syncState, onIdleTimeout: syncState });
  const latest = storage.getLatestSession();
  if (latest) stateMachine.setLastCompletedSession(latest);

  const tmpUploadDir = path.join(configManager.get().dataDir, 'tmp');
  fs.mkdirSync(tmpUploadDir, { recursive: true });
  try {
    for (const ent of fs.readdirSync(tmpUploadDir)) {
      try { fs.rmSync(path.join(tmpUploadDir, ent), { recursive: true, force: true }); } catch (_) {}
    }
  } catch (_) {}

  const autoPruneTimer = setInterval(() => {
    try {
      const days = Number(configManager.get().autoPruneDays) || 0;
      if (days > 0) storage.cleanupSessions(days);
    } catch (_) {}
  }, 3600_000);
  if (typeof autoPruneTimer.unref === 'function') autoPruneTimer.unref();

  if (!options.disableAutoBackup) {
    try {
      createRotatingSnapshot({ dataDir: configManager.get().dataDir, configPath: configManager.get().configPath, maxSnapshots: 7 });
    } catch (_) {}
  }
  const autoBackupTimer = setInterval(() => {
    try {
      if (!options.disableAutoBackup) {
        createRotatingSnapshot({ dataDir: configManager.get().dataDir, configPath: configManager.get().configPath, maxSnapshots: 7 });
      }
    } catch (_) {}
  }, 86400_000);
  if (typeof autoBackupTimer.unref === 'function') autoBackupTimer.unref();

  const app = express();
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(express.json({ limit: '2mb' }));
  const diskPhotoStorage = multer.diskStorage({
    destination: (req, file, cb) => {
      try { fs.mkdirSync(tmpUploadDir, { recursive: true }); } catch (_) {}
      cb(null, tmpUploadDir);
    },
    filename: (req, file, cb) => cb(null, `up-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`)
  });
  const uploadPhotos = multer({ storage: diskPhotoStorage, limits: { fileSize: 12 * 1024 * 1024, files: 162 } });
  const uploadFrame = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } });

  server = http.createServer(app);
  wsHub = createWsHub({ server, getPublicStatePayload, isValidAdminToken: authManager.isValidToken });

  const ctx = {
    publicDir, authManager, configManager, storage, stateMachine, printer, compositor, wsHub,
    uploadPhotos, uploadFrame, multerWrap, safePath, isSafeSeg, fail, sendErr, detectExt, buildWifiQr,
    defaultPriceForCopies, parseUnlockInput, allowedPaymentMethods: ALLOWED_PAYMENT_METHODS,
    applyCompositorMemoryProfile, buildZipBuffer, buildBackupZip,
    getNet, getSettingsPayload, getAdminSettingsPayload, getHealthPayload, getPublicStatePayload, getDashboardPayload,
    listFrames, executePrint, recordSessionPrint, syncState, syncDash
  };
  mountKioskRoutes(app, ctx);
  mountAdminRoutes(app, ctx);
  app.use((err, req, res, next) => (err ? fail(res, 500, err.message || 'เกิดข้อผิดพลาด') : next()));

  return {
    app, server, wss: wsHub.wss, configManager, storage, stateMachine, compositor,
    getNetworkInfo: getNet, getPublicStatePayload,
    async start(portOverride) {
      const p = portOverride !== undefined ? portOverride : configManager.get().port;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(p, '0.0.0.0', () => { server.removeListener('error', reject); resolve(); });
      });
      return getNet();
    },
    async close() {
      clearInterval(autoPruneTimer);
      clearInterval(autoBackupTimer);
      stateMachine.dispose();
      if (typeof compositor.dispose === 'function') await compositor.dispose();
      await wsHub.close();
      if (server.listening) await new Promise((resolve) => server.close(resolve));
    }
  };
}

if (require.main === module) {
  process.on('uncaughtException', (err) => {
    console.error('[FATAL] uncaughtException:', err?.stack || err);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[ERROR] unhandledRejection:', reason);
  });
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
