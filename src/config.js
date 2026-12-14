const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_CONFIG = {
  port: 3000, hostIp: '', adminPin: '1234', autoLockSeconds: 45, idleTimeoutSeconds: 180,
  printMode: 'mock', printerName: '', theme: 'darkroom', captureMode: '6-pick-4',
  shopName: 'บ้านกรอบ อาร์ต แอนด์ เฟรม', eventName: 'February Street Art Event'
};
const VALID_THEMES = ['darkroom', 'gallery', 'zine'];
const VALID_CAPTURE_MODES = ['6-pick-4', '4-direct'];
const KEYS = Object.keys(DEFAULT_CONFIG);
const ENV_MAP = {
  PORT: ['port', 'num'], HOST_IP: ['hostIp', 'trim'], ADMIN_PIN: ['adminPin', 'str'],
  AUTO_LOCK_SECONDS: ['autoLockSeconds', 'num'], IDLE_TIMEOUT_SECONDS: ['idleTimeoutSeconds', 'num'],
  PRINT_MODE: ['printMode', 'trim'], PRINTER_NAME: ['printerName', 'trim'],
  THEME: ['theme', 'trim'], CAPTURE_MODE: ['captureMode', 'trim']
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
  if (!VALID_THEMES.includes(merged.theme)) merged.theme = DEFAULT_CONFIG.theme;
  if (!VALID_CAPTURE_MODES.includes(merged.captureMode)) merged.captureMode = DEFAULT_CONFIG.captureMode;
  for (const k of KEYS) if (options[k] !== undefined) merged[k] = options[k];

  const rawData = options.dataDir || process.env.DATA_DIR || path.join(projectRoot, 'data');
  return { ...merged, projectRoot, configPath, dataDir: path.isAbsolute(rawData) ? rawData : path.resolve(projectRoot, rawData) };
}

function createConfigManager(options = {}) {
  let current = loadConfig(options);
  if (!fs.existsSync(current.configPath)) saveConfig(current.configPath, current);

  const enumRules = { printMode: ['mock', 'live'], theme: VALID_THEMES, captureMode: VALID_CAPTURE_MODES };
  const rangeRules = { autoLockSeconds: [5, 600], idleTimeoutSeconds: [30, 1800] };

  return {
    get: () => current,
    update(patch = {}) {
      const next = { ...current };
      for (const [k, allowed] of Object.entries(enumRules)) {
        if (patch[k] !== undefined) {
          if (!allowed.includes(patch[k])) throw new Error(`${k} must be one of: ${allowed.join(', ')}`);
          next[k] = patch[k];
        }
      }
      for (const [k, [min, max]] of Object.entries(rangeRules)) {
        if (patch[k] !== undefined) {
          const v = Number(patch[k]);
          if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${k} must be ${min}-${max}`);
          next[k] = Math.round(v);
        }
      }
      for (const k of ['printerName', 'hostIp']) if (patch[k] !== undefined) next[k] = String(patch[k]).trim();
      for (const k of ['shopName', 'eventName']) if (patch[k] !== undefined && String(patch[k]).trim()) next[k] = String(patch[k]).trim();
      saveConfig(current.configPath, next);
      current = next;
      return current;
    }
  };
}

module.exports = { DEFAULT_CONFIG, VALID_THEMES, VALID_CAPTURE_MODES, loadConfig, saveConfig, createConfigManager };
