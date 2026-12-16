const fs = require('fs');
const path = require('path');
const { getLocalDateString } = require('./storage');
const { buildZipBuffer } = require('./zipBuilder');

function readSanitizedConfigBuffer(configPath) {
  if (!configPath || !fs.existsSync(configPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const sanitized = { ...parsed };
      delete sanitized.adminPin;
      return Buffer.from(JSON.stringify(sanitized, null, 2) + '\n', 'utf8');
    }
  } catch (_) {}
  return null;
}

function createRotatingSnapshot({ dataDir, configPath, maxSnapshots = 7 } = {}) {
  if (!dataDir) return { ok: false, error: 'Missing dataDir' };
  const date = getLocalDateString();
  const backupsRoot = path.join(dataDir, 'backups');
  const snapshotDir = path.join(backupsRoot, date);
  fs.mkdirSync(snapshotDir, { recursive: true });
  const files = [];

  const dbPath = path.join(dataDir, 'db.json');
  if (fs.existsSync(dbPath)) {
    fs.copyFileSync(dbPath, path.join(snapshotDir, 'db.json'));
    files.push('db.json');
  }
  const cfgBuf = readSanitizedConfigBuffer(configPath);
  if (cfgBuf) {
    fs.writeFileSync(path.join(snapshotDir, 'config.json'), cfgBuf);
    files.push('config.json');
  }

  try {
    const keep = Math.max(1, Number(maxSnapshots) || 7);
    const dirs = fs.readdirSync(backupsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
      .map((d) => d.name)
      .sort();
    while (dirs.length > keep) {
      const oldest = dirs.shift();
      try { fs.rmSync(path.join(backupsRoot, oldest), { recursive: true, force: true }); } catch (_) {}
    }
  } catch (_) {}

  return { ok: true, date, snapshotDir, files };
}

function buildBackupZip({ dataDir, configPath, framesDir, storage } = {}) {
  const entries = [];
  if (dataDir) {
    const dbPath = path.join(dataDir, 'db.json');
    if (fs.existsSync(dbPath)) {
      entries.push({ name: 'data/db.json', data: fs.readFileSync(dbPath) });
    }
  }
  const cfgBuf = readSanitizedConfigBuffer(configPath);
  if (cfgBuf) {
    entries.push({ name: 'config.sanitized.json', data: cfgBuf });
  }
  if (framesDir && fs.existsSync(framesDir)) {
    const customNames = storage && typeof storage.getFrames === 'function'
      ? new Set(storage.getFrames().filter((f) => !f.isStarter && f.filename).map((f) => path.basename(f.filename)))
      : null;
    for (const fname of fs.readdirSync(framesDir)) {
      if (!fname.toLowerCase().endsWith('.png')) continue;
      if (customNames && !customNames.has(fname)) continue;
      const fp = path.join(framesDir, fname);
      if (fs.statSync(fp).isFile()) {
        entries.push({ name: `data/frames/${fname}`, data: fs.readFileSync(fp) });
      }
    }
  }
  return buildZipBuffer(entries);
}

module.exports = { createRotatingSnapshot, buildBackupZip };
