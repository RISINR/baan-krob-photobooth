const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STARTER_FRAME_SPECS = [
  { id: 'starter-baan-krob-classic-grid', filename: 'baan-krob-classic-grid.png', name: 'บ้านกรอบ คลาสสิก (4 ช่อง)', layout: '4-grid', isStarter: true },
  { id: 'starter-street-zine-feb-grid', filename: 'street-zine-feb-grid.png', name: 'Street Zine กุมภาฯ (4 ช่อง)', layout: '4-grid', isStarter: true },
  { id: 'starter-baan-krob-dual-strip', filename: 'baan-krob-dual-strip.png', name: 'บ้านกรอบ สตริปคู่ 2x6', layout: 'dual-strip', isStarter: true }
];

const emptyDb = () => ({ frames: [], sessions: [], printJobs: [], daily: {}, totals: { sessionsCount: 0, printsCount: 0 } });
const getLocalDateString = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function dirSizeBytes(dir) {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) total += dirSizeBytes(p);
    else try { total += fs.statSync(p).size; } catch (_) {}
  }
  return total;
}

function createStorage({ dataDir, starterFramesDir }) {
  const framesDir = path.join(dataDir, 'frames');
  const sessionsDir = path.join(dataDir, 'sessions');
  const dbPath = path.join(dataDir, 'db.json');
  fs.mkdirSync(framesDir, { recursive: true });
  fs.mkdirSync(sessionsDir, { recursive: true });

  function loadDb() {
    if (!fs.existsSync(dbPath)) return emptyDb();
    try {
      const p = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
      if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('db root must be an object');
      return {
        frames: Array.isArray(p.frames) ? p.frames : [],
        sessions: Array.isArray(p.sessions) ? p.sessions : [],
        printJobs: Array.isArray(p.printJobs) ? p.printJobs.slice(0, 100) : [],
        daily: p.daily && typeof p.daily === 'object' ? p.daily : {},
        totals: { sessionsCount: Number(p.totals?.sessionsCount) || 0, printsCount: Number(p.totals?.printsCount) || 0 }
      };
    } catch (err) {
      const backup = path.join(dataDir, `db.corrupt.${Date.now()}.json`);
      console.warn(`[storage] Corrupted db.json, backed up to ${backup}: ${err.message}`);
      try { fs.copyFileSync(dbPath, backup); } catch (_) {}
      return emptyDb();
    }
  }

  const db = loadDb();
  const save = () => writeJsonAtomic(dbPath, db);
  const bumpCounters = (sessDelta, printDelta) => {
    const today = getLocalDateString();
    db.daily[today] = db.daily[today] || { sessionsCount: 0, printsCount: 0 };
    db.daily[today].sessionsCount += sessDelta;
    db.daily[today].printsCount += printDelta;
    db.totals.sessionsCount += sessDelta;
    db.totals.printsCount += printDelta;
  };

  function seedStarterFrames() {
    if (db.frames.length > 0) return db.frames;
    const seeded = [];
    for (const s of STARTER_FRAME_SPECS) {
      const dest = path.join(framesDir, s.filename);
      if (!fs.existsSync(dest) && starterFramesDir) {
        const src = path.join(starterFramesDir, s.filename);
        if (fs.existsSync(src)) fs.copyFileSync(src, dest);
      }
      if (fs.existsSync(dest)) seeded.push({ ...s, url: `/media/frames/${s.filename}`, active: true, createdAt: new Date().toISOString() });
    }
    if (seeded.length) { db.frames = seeded; save(); }
    return db.frames;
  }
  seedStarterFrames();

  return {
    dataDir, framesDir, sessionsDir, dbPath, seedStarterFrames, getLocalDateString,
    getFrames: ({ activeOnly = false } = {}) => (activeOnly ? db.frames.filter((f) => f.active) : [...db.frames]),
    getFrameById: (id) => db.frames.find((f) => f.id === id) || null,
    addFrame(frame) { db.frames.push(frame); save(); return frame; },
    updateFrame(id, patch) {
      const i = db.frames.findIndex((f) => f.id === id);
      if (i === -1) return null;
      db.frames[i] = {
        ...db.frames[i],
        ...(patch.name !== undefined ? { name: String(patch.name).trim() } : {}),
        ...(patch.layout !== undefined ? { layout: patch.layout } : {}),
        ...(patch.active !== undefined ? { active: Boolean(patch.active) } : {})
      };
      save();
      return db.frames[i];
    },
    deleteFrame(id) {
      const i = db.frames.findIndex((f) => f.id === id);
      if (i === -1) return null;
      const [removed] = db.frames.splice(i, 1);
      save();
      const fp = path.join(framesDir, removed.filename);
      if (fs.existsSync(fp)) try { fs.unlinkSync(fp); } catch (_) {}
      return removed;
    },
    addSession(session) { db.sessions.unshift(session); bumpCounters(1, Number(session.printCount) || 0); save(); return session; },
    getSessions: () => [...db.sessions],
    getSessionById: (id) => db.sessions.find((s) => s.id === id) || null,
    getLatestSession: () => db.sessions[0] || null,
    incrementPrints(sessionId, count = 1) {
      const delta = Number(count) || 0;
      const s = delta > 0 ? db.sessions.find((x) => x.id === sessionId) : null;
      if (!s) return null;
      s.printCount = (Number(s.printCount) || 0) + delta;
      bumpCounters(0, delta);
      save();
      return s;
    },
    getStats() {
      const date = getLocalDateString();
      const t = db.daily[date] || { sessionsCount: 0, printsCount: 0 };
      return {
        today: { date, sessionsCount: Number(t.sessionsCount) || 0, printsCount: Number(t.printsCount) || 0 },
        totals: { sessionsCount: Number(db.totals.sessionsCount) || 0, printsCount: Number(db.totals.printsCount) || 0 }
      };
    },
    getDiskUsage() {
      const totalBytes = dirSizeBytes(sessionsDir);
      return { sessionsCount: db.sessions.length, totalBytes, totalMB: Number((totalBytes / 1048576).toFixed(2)) };
    },
    cleanupSessions(olderThanDays = 0) {
      const days = Math.max(0, Number(olderThanDays) || 0);
      const cutoff = days > 0 ? Date.now() - days * 86400000 : Infinity;
      const kept = [];
      let removedCount = 0, freedBytes = 0;
      for (const s of db.sessions) {
        const ts = Date.parse(s.completedAt || s.createdAt || '') || 0;
        if (days === 0 || ts < cutoff) {
          const dir = path.join(sessionsDir, path.basename(String(s.id || '')));
          freedBytes += dirSizeBytes(dir);
          if (fs.existsSync(dir)) try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
          removedCount += 1;
        } else {
          kept.push(s);
        }
      }
      if (days === 0 && fs.existsSync(sessionsDir)) {
        for (const ent of fs.readdirSync(sessionsDir)) {
          const p = path.join(sessionsDir, ent);
          freedBytes += dirSizeBytes(p);
          try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) {}
        }
      }
      db.sessions = kept;
      save();
      return { removedCount, freedBytes, remainingSessions: db.sessions.length };
    },
    addPrintJob(job) {
      const entry = {
        id: job.id || `pj-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        sessionId: job.sessionId || null, type: job.type || 'session', filePath: job.filePath || '',
        copies: Number(job.copies) || 1, mode: job.mode || 'mock', printerName: job.printerName || '',
        status: job.status || 'mock', error: job.error || null, createdAt: job.createdAt || new Date().toISOString()
      };
      db.printJobs.unshift(entry);
      if (db.printJobs.length > 100) db.printJobs.length = 100;
      save();
      return entry;
    },
    getPrintJobs: (limit = 50) => db.printJobs.slice(0, Math.max(1, Number(limit) || 50)),
    getPrintJobById: (id) => db.printJobs.find((j) => j.id === id) || null
  };
}

module.exports = { STARTER_FRAME_SPECS, getLocalDateString, createStorage };