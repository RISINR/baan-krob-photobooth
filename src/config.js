const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_CONFIG = {
  port: 3000, hostIp: '', adminPin: '1234',
  shopName: 'บ้านกรอบ อาร์ต แอนด์ เฟรม', eventName: 'February Street Art Event', standbyHeadline: '',
  theme: 'darkroom', defaultLang: 'th', animationsEnabled: true,
  captureMode: '6-pick-4', countdownSeconds: 3, shotDelayMs: 750,
  cameraQuality: 'hd', cameraMirror: true, soundEnabled: true, flashEnabled: true, allowRetake: true,
  defaultFilter: 'natural', filterBrightness: 1.03, filterContrast: 1.0, filterSaturation: 1.06,
  gifEnabled: true, gifDelayMs: 650, gifWidth: 400, stampDate: true,
  defaultCopies: 1, autoLockSeconds: 45, idleTimeoutSeconds: 180,
  wifiSsid: '', wifiPassword: '', printMode: 'mock', printerName: ''
};
const KEYS = Object.keys(DEFAULT_CONFIG);
const ENUM_RULES = {
  printMode: ['mock', 'live'], theme: ['darkroom', 'gallery', 'zine'],
  defaultLang: ['th', 'en', 'zh', 'lo'], captureMode: ['6-pick-4', '4-direct'],
  cameraQuality: ['sd', 'hd', 'fhd'], defaultFilter: ['natural', 'soft-glow', 'zine-bw', 'vintage'],
  gifWidth: [320, 400, 540], defaultCopies: [0, 1, 2]
};
const RANGE_RULES = {
  port: [1024, 65535, 'int'], countdownSeconds: [2, 5, 'int'], shotDelayMs: [300, 2500, 'int'],
  gifDelayMs: [200, 1500, 'int'], autoLockSeconds: [5, 600, 'int'], idleTimeoutSeconds: [30, 1800, 'int'],
  filterBrightness: [0.7, 1.4, 'float'], filterContrast: [0.7, 1.8, 'float'], filterSaturation: [0.5, 1.6, 'float']
};
const BOOL_KEYS = ['animationsEnabled', 'cameraMirror', 'soundEnabled', 'flashEnabled', 'allowRetake', 'gifEnabled', 'stampDate'];
const ENV_MAP = {
  PORT: ['port', 'num'], HOST_IP: ['hostIp', 'trim'], ADMIN_PIN: ['adminPin', 'str'],
  AUTO_LOCK_SECONDS: ['autoLockSeconds', 'num'], IDLE_TIMEOUT_SECONDS: ['idleTimeoutSeconds', 'num'],
  PRINT_MODE: ['printMode', 'trim'], PRINTER_NAME: ['printerName', 'trim'],
  THEME: ['theme', 'trim'], CAPTURE_MODE: ['captureMode', 'trim'], DEFAULT_LANG: ['defaultLang', 'trim']
};

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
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
  for (const k of KEYS) if (options[k] !== undefined) merged[k] = options[k];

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
      for (const k of ['printerName', 'hostIp', 'standbyHeadline', 'wifiSsid', 'wifiPassword']) if (patch[k] !== undefined) next[k] = String(patch[k]).trim();
      for (const k of ['shopName', 'eventName']) if (patch[k] !== undefined && String(patch[k]).trim()) next[k] = String(patch[k]).trim();
      saveConfig(current.configPath, next);
      current = next;
      return current;
    },
    setPin(newPin) {
      const pin = String(newPin ?? '').trim();
      if (!/^\d{4,12}$/.test(pin)) throw new Error('รหัส PIN ต้องเป็นตัวเลข 4–12 หลัก');
      current = { ...current, adminPin: pin };
      saveConfig(current.configPath, current);
      return current;
    },
    resetDefaults() {
      current = { ...current, ...DEFAULT_CONFIG, adminPin: current.adminPin };
      saveConfig(current.configPath, current);
      return current;
    }
  };
}

module.exports = {
  DEFAULT_CONFIG, VALID_THEMES: ENUM_RULES.theme, VALID_CAPTURE_MODES: ENUM_RULES.captureMode,
  loadConfig, saveConfig, toPublicConfig, toAdminSettings, createConfigManager
};