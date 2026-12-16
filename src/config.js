const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_CONFIG = {
  port: 3000, hostIp: '', adminPin: '1234',
  boothId: '', boothName: 'ตู้ที่ 1 (หน้าร้าน)', pairingCode: '',
  price1Copy: 100, price2Copies: 150, priceDigital: 60, costPerPrint: 15,
  shopName: 'บ้านกรอบ อาร์ต แอนด์ เฟรม', eventName: 'February Street Art Event', standbyHeadline: '',
  theme: 'darkroom', defaultLang: 'th', animationsEnabled: true,
  captureMode: '6-pick-4', countdownSeconds: 3, shotDelayMs: 750,
  cameraQuality: 'hd', cameraMirror: true, cameraDeviceId: '', soundEnabled: true, flashEnabled: true, allowRetake: true,
  defaultFilter: 'natural', filterBrightness: 1.03, filterContrast: 1.0, filterSaturation: 1.06,
  gifEnabled: true, gifDelayMs: 650, gifWidth: 400, stampDate: true,
  lowRamMode: true,
  featureSingleRetake: true, featureStudioStickers: true, featureMp4Video: true,
  featureFrameBuilder: true, featurePromptPayQr: false, featureResultExtend: true, promptPayId: '',
  socialHandle: '', socialHashtag: '',
  autoPruneDays: 0,
  boothRulesText: '', rulesTimeoutSeconds: 20, captureReadySeconds: 30, studioPickSeconds: 60, studioDecorateSeconds: 60,
  defaultCopies: 1, autoLockSeconds: 45, idleTimeoutSeconds: 180,
  wifiSsid: '', wifiPassword: '', printMode: 'mock', printerName: '', receiptWidthMm: 80,
  paperRemaining: 100, paperLowThreshold: 20, diskWarnMB: 500
};
const KEYS = Object.keys(DEFAULT_CONFIG);
const ENUM_RULES = {
  printMode: ['mock', 'live'], theme: ['darkroom', 'gallery', 'zine'],
  defaultLang: ['th', 'en', 'zh', 'lo'], captureMode: ['6-pick-4', '4-direct'],
  cameraQuality: ['sd', 'hd', 'fhd'], defaultFilter: ['natural', 'soft-glow', 'zine-bw', 'vintage'],
  gifWidth: [320, 400, 540], defaultCopies: [0, 1, 2], receiptWidthMm: [58, 80]
};
const RANGE_RULES = {
  port: [1024, 65535, 'int'], countdownSeconds: [2, 5, 'int'], shotDelayMs: [300, 2500, 'int'],
  gifDelayMs: [200, 1500, 'int'], autoLockSeconds: [5, 600, 'int'], idleTimeoutSeconds: [30, 1800, 'int'],
  rulesTimeoutSeconds: [5, 120, 'int'], captureReadySeconds: [10, 180, 'int'],
  studioPickSeconds: [15, 300, 'int'], studioDecorateSeconds: [15, 300, 'int'],
  autoPruneDays: [0, 365, 'int'],
  price1Copy: [0, 10000, 'int'], price2Copies: [0, 10000, 'int'], priceDigital: [0, 10000, 'int'], costPerPrint: [0, 5000, 'int'],
  filterBrightness: [0.7, 1.4, 'float'], filterContrast: [0.7, 1.8, 'float'], filterSaturation: [0.5, 1.6, 'float'],
  paperRemaining: [0, 10000, 'int'], paperLowThreshold: [0, 1000, 'int'], diskWarnMB: [50, 50000, 'int']
};
const genBoothId = () => `booth-${crypto.randomBytes(2).toString('hex')}`;
const genPairCode = () => crypto.randomBytes(3).toString('hex').toUpperCase();
const BOOL_KEYS = [
  'animationsEnabled', 'cameraMirror', 'soundEnabled', 'flashEnabled', 'allowRetake',
  'gifEnabled', 'stampDate', 'lowRamMode', 'featureSingleRetake', 'featureStudioStickers',
  'featureMp4Video', 'featureFrameBuilder', 'featurePromptPayQr', 'featureResultExtend'
];
const ENV_MAP = {
  PORT: ['port', 'num'], HOST_IP: ['hostIp', 'trim'], ADMIN_PIN: ['adminPin', 'str'],
  AUTO_LOCK_SECONDS: ['autoLockSeconds', 'num'], IDLE_TIMEOUT_SECONDS: ['idleTimeoutSeconds', 'num'],
  PRINT_MODE: ['printMode', 'trim'], PRINTER_NAME: ['printerName', 'trim'],
  THEME: ['theme', 'trim'], CAPTURE_MODE: ['captureMode', 'trim'], DEFAULT_LANG: ['defaultLang', 'trim']
};

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin ?? ''), salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function isHashedPin(val) {
  return typeof val === 'string' && /^scrypt\$[a-f0-9]+\$[a-f0-9]+$/.test(val);
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const payload = JSON.stringify(data, null, 2) + '\n';
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, payload, 'utf8');
    try { fs.fsyncSync(fd); } catch (_) {}
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      if ((err.code === 'EPERM' || err.code === 'EBUSY') && attempt < 4) {
        const until = Date.now() + 15 * (attempt + 1);
        while (Date.now() < until) {}
        continue;
      }
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      throw err;
    }
  }
}

function saveConfig(configPath, cfg) {
  const out = Object.fromEntries(KEYS.map((k) => [k, cfg[k]]));
  writeJsonAtomic(configPath, out);
  return out;
}

function toAdminSettings(cfg) {
  const out = {};
  for (const k of KEYS) if (k !== 'adminPin') out[k] = cfg[k];
  return out;
}

function toPublicConfig(cfg) {
  const out = toAdminSettings(cfg);
  delete out.wifiPassword;
  delete out.pairingCode;
  delete out.promptPayId;
  return out;
}

function loadConfig(options = {}) {
  const projectRoot = options.projectRoot || path.resolve(__dirname, '..');
  const configPath = path.resolve(options.configPath || process.env.CONFIG_PATH || path.join(projectRoot, 'config.json'));
  let fileConfig = {};
  if (fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid JSON object');
      fileConfig = parsed;
    } catch (err) {
      const corruptPath = path.join(path.dirname(configPath), `config.corrupt.${Date.now()}.json`);
      console.warn(`[config] Corrupted ${configPath}, backed up to ${corruptPath}: ${err.message}`);
      try { fs.renameSync(configPath, corruptPath); } catch (_) {}
      writeJsonAtomic(configPath, DEFAULT_CONFIG);
    }
  }

  const merged = { ...DEFAULT_CONFIG, ...fileConfig };
  for (const [envKey, [cfgKey, kind]] of Object.entries(ENV_MAP)) {
    const raw = process.env[envKey];
    if (raw === undefined || (raw === '' && kind !== 'trim')) continue;
    if (kind === 'num') { const n = Number(raw); if (Number.isFinite(n)) merged[cfgKey] = n; }
    else merged[cfgKey] = kind === 'trim' ? String(raw).trim() : String(raw);
  }
  for (const [k, allowed] of Object.entries(ENUM_RULES)) if (!allowed.includes(merged[k])) merged[k] = DEFAULT_CONFIG[k];
  for (const [k, [min, max, kind]] of Object.entries(RANGE_RULES)) {
    const v = Number(merged[k]);
    if (!Number.isFinite(v) || v < min || v > max) merged[k] = DEFAULT_CONFIG[k];
    else merged[k] = kind === 'int' ? Math.round(v) : Math.round(v * 100) / 100;
  }
  for (const k of KEYS) if (options[k] !== undefined) merged[k] = options[k];
  if (!merged.boothId || !/^[a-zA-Z0-9_-]{2,32}$/.test(merged.boothId)) merged.boothId = genBoothId();
  if (!merged.pairingCode) merged.pairingCode = genPairCode();

  const rawData = options.dataDir || process.env.DATA_DIR || path.join(projectRoot, 'data');
  return { ...merged, projectRoot, configPath, dataDir: path.isAbsolute(rawData) ? rawData : path.resolve(projectRoot, rawData) };
}

function createConfigManager(options = {}) {
  let current = loadConfig(options);
  if (!fs.existsSync(current.configPath)) saveConfig(current.configPath, current);

  return {
    get: () => current,
    getPublic: () => toPublicConfig(current),
    getAdminSettings: () => toAdminSettings(current),
    update(patch = {}) {
      const next = { ...current };
      for (const [k, allowed] of Object.entries(ENUM_RULES)) {
        if (patch[k] !== undefined) {
          const val = typeof allowed[0] === 'number' ? Number(patch[k]) : patch[k];
          if (!allowed.includes(val)) throw new Error(`${k} must be one of: ${allowed.join(', ')}`);
          next[k] = val;
        }
      }
      for (const [k, [min, max, kind]] of Object.entries(RANGE_RULES)) {
        if (patch[k] !== undefined) {
          const v = Number(patch[k]);
          if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${k} must be ${min}-${max}`);
          next[k] = kind === 'int' ? Math.round(v) : Math.round(v * 100) / 100;
        }
      }
      for (const k of BOOL_KEYS) if (patch[k] !== undefined) next[k] = Boolean(patch[k]);
      for (const k of ['printerName', 'hostIp', 'standbyHeadline', 'wifiSsid', 'wifiPassword', 'cameraDeviceId']) if (patch[k] !== undefined) next[k] = String(patch[k]).trim();
      for (const k of ['socialHandle', 'socialHashtag']) if (patch[k] !== undefined) next[k] = String(patch[k]).trim().slice(0, 80);
      if (patch.promptPayId !== undefined) next.promptPayId = String(patch.promptPayId).replace(/[^\d-\s]/g, '').trim().slice(0, 32);
      if (patch.boothRulesText !== undefined) next.boothRulesText = String(patch.boothRulesText).trim().slice(0, 800);
      for (const k of ['shopName', 'eventName', 'boothName']) if (patch[k] !== undefined && String(patch[k]).trim()) next[k] = String(patch[k]).trim();
      if (patch.boothId !== undefined && /^[a-zA-Z0-9_-]{2,32}$/.test(String(patch.boothId).trim())) next.boothId = String(patch.boothId).trim();
      saveConfig(current.configPath, next);
      current = next;
      return current;
    },
    regeneratePairingCode() {
      current = { ...current, pairingCode: genPairCode() };
      saveConfig(current.configPath, current);
      return current.pairingCode;
    },
    setPin(newPin) {
      const pin = String(newPin ?? '').trim();
      if (!/^\d{4,12}$/.test(pin)) throw new Error('รหัส PIN ต้องเป็นตัวเลข 4–12 หลัก');
      current = { ...current, adminPin: hashPin(pin) };
      saveConfig(current.configPath, current);
      return current;
    },
    resetDefaults() {
      current = { ...current, ...DEFAULT_CONFIG, adminPin: current.adminPin, boothId: current.boothId || genBoothId(), pairingCode: current.pairingCode || genPairCode() };
      saveConfig(current.configPath, current);
      return current;
    }
  };
}

module.exports = {
  DEFAULT_CONFIG, VALID_THEMES: ENUM_RULES.theme, VALID_CAPTURE_MODES: ENUM_RULES.captureMode,
  loadConfig, saveConfig, writeJsonAtomic, toPublicConfig, toAdminSettings, createConfigManager,
  hashPin, isHashedPin
};