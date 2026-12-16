const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeJsonAtomic } = require('./config');

const STARTER_FRAME_SPECS = [
  { id: 'starter-baan-krob-classic-grid', filename: 'baan-krob-classic-grid.png', name: 'บ้านกรอบ คลาสสิก (4 ช่อง)', layout: '4-grid', isStarter: true },
  { id: 'starter-street-zine-feb-grid', filename: 'street-zine-feb-grid.png', name: 'Street Zine กุมภาฯ (4 ช่อง)', layout: '4-grid', isStarter: true },
  { id: 'starter-baan-krob-dual-strip', filename: 'baan-krob-dual-strip.png', name: 'บ้านกรอบ สตริปคู่ 2x6', layout: 'dual-strip', isStarter: true },
  { id: 'starter-minimal-cream-grid', filename: 'minimal-cream-grid.png', name: 'มินิมอล ครีมสตูดิโอ', layout: '4-grid', isStarter: true },
  { id: 'starter-pastel-cute-grid', filename: 'pastel-cute-grid.png', name: 'พาสเทล คิวท์', layout: '4-grid', isStarter: true },
  { id: 'starter-retro-film-strip', filename: 'retro-film-strip.png', name: 'ฟิล์ม 35mm สตริปคู่ 2x6', layout: 'dual-strip', isStarter: true },
  { id: 'starter-y2k-chrome-strip', filename: 'y2k-chrome-strip.png', name: 'Y2K ป๊อป สตริปคู่ 2x6', layout: 'dual-strip', isStarter: true },
  { id: 'starter-gallery-magazine-poster', filename: 'gallery-magazine-poster.png', name: 'ปกนิตยสาร BAAN KROB', layout: '1-poster', isStarter: true },
  { id: 'starter-polaroid-archive-poster', filename: 'polaroid-archive-poster.png', name: 'โพลารอยด์ใหญ่ วินเทจ', layout: '1-poster', isStarter: true },
  { id: 'starter-duo-postcard-2grid', filename: 'duo-postcard-2grid.png', name: 'โปสการ์ดคู่ แกลเลอรี', layout: '2-grid', isStarter: true },
  { id: 'starter-film-contact-2grid', filename: 'film-contact-2grid.png', name: 'ฟิล์มคู่ ซีนีม่า', layout: '2-grid', isStarter: true },
  { id: 'starter-street-collage-6grid', filename: 'street-collage-6grid.png', name: 'คอลลาจ 6 ช่อง สตูดิโอ', layout: '6-grid', isStarter: true }
];

const STARTER_SEED_VERSION = 5;
const PAYMENT_METHODS = new Set(['cash', 'transfer', 'free']);
const resolvePaymentMethod = (pm, revenue) => (PAYMENT_METHODS.has(pm) ? pm : (Number(revenue) === 0 ? 'free' : 'cash'));
const emptyTotals = () => ({ sessionsCount: 0, printsCount: 0, revenue: 0, cost: 0, profit: 0 });
const emptyDb = () => ({ frames: [], starterSeedVersion: 0, sessions: [], ledger: [], peers: [], printJobs: [], shifts: [], daily: {}, totals: emptyTotals() });
const getLocalDateString = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function toLedgerEntry(s) {
  const dt = new Date(s.completedAt || s.createdAt || Date.now());
  const date = getLocalDateString(Number.isNaN(dt.getTime()) ? new Date() : dt);
  const hour = Number.isNaN(dt.getTime()) ? 0 : dt.getHours();
  const revenue = Number(s.revenue) || 0, cost = Number(s.cost) || 0;
  const completedAt = s.completedAt || s.createdAt || dt.toISOString();
  return {
    id: s.id, boothId: s.boothId || 'booth-1', createdAt: s.createdAt || dt.toISOString(), completedAt, date, hour,
    copiesRequested: Number(s.copiesRequested ?? s.printCount) || 0, printCount: Number(s.printCount) || 0,
    revenue, cost, profit: s.profit !== undefined ? Number(s.profit) : revenue - cost,
    paymentMethod: resolvePaymentMethod(s.paymentMethod, revenue),
    frameName: s.frameName || '', filter: s.filter || 'natural', layout: s.layout || '4-grid'
  };
}

function dirSizeBytes(dir) {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    total += ent.isDirectory() ? dirSizeBytes(p) : (fs.statSync(p)?.size || 0);
  }
  return total;
}

async function dirSizeBytesAsync(dir) {
  try {
    const ents = await fs.promises.readdir(dir, { withFileTypes: true });
    let total = 0;
    for (const ent of ents) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) total += await dirSizeBytesAsync(p);
      else {
        try {
          const st = await fs.promises.stat(p);
          total += st.size || 0;
        } catch (_) {}
      }
    }
    return total;
  } catch (_) {
    return 0;
  }
}

function createStorage({ dataDir, starterFramesDir }) {
  const framesDir = path.join(dataDir, 'frames'), sessionsDir = path.join(dataDir, 'sessions'), dbPath = path.join(dataDir, 'db.json');
  fs.mkdirSync(framesDir, { recursive: true });
  fs.mkdirSync(sessionsDir, { recursive: true });

  function loadDb() {
    if (!fs.existsSync(dbPath)) return emptyDb();
    try {
      const p = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
      if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('db root must be an object');
      const sessions = Array.isArray(p.sessions) ? p.sessions : [];
      const ledger = Array.isArray(p.ledger) ? p.ledger : sessions.map(toLedgerEntry);
      return {
        frames: Array.isArray(p.frames) ? p.frames : [],
        starterSeedVersion: Number(p.starterSeedVersion) || 0,
        sessions, ledger: ledger.slice(0, 10000),
        peers: Array.isArray(p.peers) ? p.peers : [],
        printJobs: Array.isArray(p.printJobs) ? p.printJobs.slice(0, 100) : [],
        shifts: Array.isArray(p.shifts) ? p.shifts.slice(0, 500) : [],
        daily: p.daily && typeof p.daily === 'object' ? p.daily : {},
        totals: { ...emptyTotals(), ...(p.totals || {}), sessionsCount: Number(p.totals?.sessionsCount) || 0, printsCount: Number(p.totals?.printsCount) || 0, revenue: Number(p.totals?.revenue) || 0, cost: Number(p.totals?.cost) || 0, profit: Number(p.totals?.profit) || 0 }
      };
    } catch (err) {
      const backup = path.join(dataDir, `db.corrupt.${Date.now()}.json`);
      console.warn(`[storage] Corrupted db.json, backed up to ${backup}: ${err.message}`);
      try { fs.copyFileSync(dbPath, backup); } catch (_) {}
      return emptyDb();
    }
  }

  const db = loadDb();
  let diskCache = null;
  let diskCacheTs = 0;
  let diskRefreshing = false;
  const invalidateDiskCache = () => { diskCacheTs = 0; };
  const refreshDiskUsageAsync = () => {
    if (diskRefreshing) return;
    diskRefreshing = true;
    (async () => {
      try {
        const totalBytes = await dirSizeBytesAsync(sessionsDir);
        let freeDiskMB = null;
        if (typeof fs.promises.statfs === 'function') {
          try {
            const st = await fs.promises.statfs(dataDir);
            if (st && Number.isFinite(st.bavail) && Number.isFinite(st.bsize)) {
              freeDiskMB = Math.round((st.bavail * st.bsize) / 1048576);
            }
          } catch (_) {}
        }
        diskCache = { totalBytes, totalMB: Number((totalBytes / 1048576).toFixed(2)), freeDiskMB };
        diskCacheTs = Date.now();
      } catch (_) {}
      finally { diskRefreshing = false; }
    })();
  };
  const save = () => writeJsonAtomic(dbPath, db);
  const bumpCounters = (sessD, printD, revD = 0, costD = 0) => {
    const today = getLocalDateString(), profD = revD - costD;
    const d = db.daily[today] = { ...emptyTotals(), ...(db.daily[today] || {}) };
    d.sessionsCount += sessD; d.printsCount += printD; d.revenue += revD; d.cost += costD; d.profit += profD;
    db.totals.sessionsCount += sessD; db.totals.printsCount += printD;
    db.totals.revenue += revD; db.totals.cost += costD; db.totals.profit += profD;
  };

  function ensureStarterFile(spec) {
    const dest = path.join(framesDir, spec.filename);
    if (!fs.existsSync(dest) && starterFramesDir) {
      const src = path.join(starterFramesDir, spec.filename);
      if (fs.existsSync(src)) fs.copyFileSync(src, dest);
    }
    return fs.existsSync(dest)
      ? { ...spec, url: `/media/frames/${spec.filename}`, active: true, createdAt: new Date().toISOString() }
      : null;
  }

  function seedStarterFrames() {
    if (db.frames.length === 0) {
      const seeded = STARTER_FRAME_SPECS.map(ensureStarterFile).filter(Boolean);
      if (seeded.length) {
        db.frames = seeded;
        db.starterSeedVersion = STARTER_SEED_VERSION;
        save();
      }
      return db.frames;
    }
    if ((db.starterSeedVersion || 0) < STARTER_SEED_VERSION) {
      let added = 0;
      for (const s of STARTER_FRAME_SPECS) {
        const exists = db.frames.some((f) => f.id === s.id || f.filename === s.filename);
        if (exists) continue;
        const rec = ensureStarterFile(s);
        if (rec) {
          db.frames.push(rec);
          added += 1;
        }
      }
      db.starterSeedVersion = STARTER_SEED_VERSION;
      save();
    }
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
      db.frames[i] = { ...db.frames[i], ...(patch.name !== undefined ? { name: String(patch.name).trim() } : {}), ...(patch.layout !== undefined ? { layout: patch.layout } : {}), ...(patch.active !== undefined ? { active: Boolean(patch.active) } : {}) };
      save(); return db.frames[i];
    },
    deleteFrame(id) {
      const i = db.frames.findIndex((f) => f.id === id);
      if (i === -1) return null;
      const [removed] = db.frames.splice(i, 1); save();
      const seg = path.basename(String(removed.filename || '')).trim();
      const base = path.resolve(framesDir);
      const fp = seg && seg !== '.' && seg !== '..' ? path.resolve(base, seg) : '';
      if (fp && fp.startsWith(base + path.sep) && fs.existsSync(fp)) try { fs.unlinkSync(fp); } catch (_) {}
      return removed;
    },
    reorderFrames(orderedIds) {
      if (!Array.isArray(orderedIds)) return [...db.frames];
      const byId = new Map(db.frames.map((f) => [f.id, f]));
      const next = [];
      const seen = new Set();
      for (const rawId of orderedIds) {
        const id = String(rawId || '').trim();
        if (id && !seen.has(id) && byId.has(id)) {
          next.push(byId.get(id));
          seen.add(id);
        }
      }
      for (const f of db.frames) {
        if (!seen.has(f.id)) next.push(f);
      }
      db.frames = next;
      save();
      return [...db.frames];
    },
    addSession(session) {
      const rev = Number(session.revenue) || 0, cost = Number(session.cost) || 0;
      const paymentMethod = resolvePaymentMethod(session.paymentMethod, rev);
      const { qrDataUrl, wifiQrDataUrl, ...rest } = session;
      const persisted = { ...rest, paymentMethod, revenue: rev, cost, profit: rev - cost };
      db.sessions.unshift(persisted);
      db.ledger.unshift(toLedgerEntry(persisted));
      if (db.ledger.length > 10000) db.ledger.length = 10000;
      bumpCounters(1, Number(persisted.printCount) || 0, rev, cost);
      save();
      invalidateDiskCache();
      return { ...persisted, qrDataUrl: qrDataUrl || null, wifiQrDataUrl: wifiQrDataUrl || null };
    },
    getSessions: () => [...db.sessions],
    getSessionById: (id) => db.sessions.find((s) => s.id === id) || null,
    getLatestSession: () => db.sessions[0] || null,
    incrementPrints(sessionId, count = 1, costPerPrint = 0) {
      const delta = Number(count) || 0;
      if (delta <= 0) return null;
      const s = db.sessions.find((x) => x.id === sessionId);
      const l = db.ledger.find((x) => x.id === sessionId);
      if (!s && !l) return null;
      const costDelta = delta * (Number(costPerPrint) || 0);
      if (s) { s.printCount = (Number(s.printCount) || 0) + delta; s.cost = (Number(s.cost) || 0) + costDelta; s.profit = (Number(s.revenue) || 0) - s.cost; }
      if (l) { l.printCount = (Number(l.printCount) || 0) + delta; l.cost = (Number(l.cost) || 0) + costDelta; l.profit = (Number(l.revenue) || 0) - l.cost; }
      bumpCounters(0, delta, 0, costDelta); save();
      return s || l;
    },
    getStats() {
      const date = getLocalDateString(), t = db.daily[date] || {};
      return {
        today: { date, sessionsCount: Number(t.sessionsCount) || 0, printsCount: Number(t.printsCount) || 0, revenue: Number(t.revenue) || 0, cost: Number(t.cost) || 0, profit: Number(t.profit) || 0 },
        totals: { sessionsCount: Number(db.totals.sessionsCount) || 0, printsCount: Number(db.totals.printsCount) || 0, revenue: Number(db.totals.revenue) || 0, cost: Number(db.totals.cost) || 0, profit: Number(db.totals.profit) || 0 }
      };
    },
    getAnalytics(range = '7d') {
      const now = new Date(), todayStr = getLocalDateString(now), monthStr = todayStr.slice(0, 7);
      const daysBack = range === 'today' ? 0 : range === '30d' ? 29 : 6;
      const cutoffStr = getLocalDateString(new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack));
      const rows = db.ledger.filter((r) => {
        if (range === 'all') return true;
        if (range === 'today') return r.date === todayStr;
        if (range === 'month') return (r.date || '').startsWith(monthStr);
        return (r.date || '') >= cutoffStr;
      }).map((r) => ({ ...r, paymentMethod: resolvePaymentMethod(r.paymentMethod, r.revenue) }));
      const summary = emptyTotals();
      const byPayment = {
        cash: { count: 0, revenue: 0 },
        transfer: { count: 0, revenue: 0 },
        free: { count: 0, revenue: 0 }
      };
      const seriesMap = new Map(), frameMap = new Map(), filterMap = new Map(), hourCounts = Array(24).fill(0);
      for (const r of rows) {
        summary.sessionsCount += 1; summary.printsCount += r.printCount;
        summary.revenue += r.revenue; summary.cost += r.cost; summary.profit += r.profit;
        const pm = byPayment[r.paymentMethod] ? r.paymentMethod : 'cash';
        byPayment[pm].count += 1;
        byPayment[pm].revenue += r.revenue;
        const h = Math.max(0, Math.min(23, Number(r.hour) || 0));
        hourCounts[h] += 1;
        const sKey = range === 'today' ? `${String(h).padStart(2, '0')}:00` : range === 'all' ? (r.date || '').slice(0, 7) : r.date;
        const b = seriesMap.get(sKey) || { key: sKey, label: range === 'today' ? sKey : sKey.slice(5), ...emptyTotals() };
        b.sessionsCount += 1; b.printsCount += r.printCount; b.revenue += r.revenue; b.cost += r.cost; b.profit += r.profit;
        seriesMap.set(sKey, b);
        if (r.frameName) frameMap.set(r.frameName, (frameMap.get(r.frameName) || 0) + 1);
        if (r.filter) filterMap.set(r.filter, (filterMap.get(r.filter) || 0) + 1);
      }
      summary.avgRevenue = summary.sessionsCount ? Math.round(summary.revenue / summary.sessionsCount) : 0;
      summary.byPayment = byPayment;
      const series = [...seriesMap.values()].sort((a, b) => a.key.localeCompare(b.key));
      const topFrames = [...frameMap.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 5);
      const topFilters = [...filterMap.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count);
      const byHour = hourCounts.map((count, hour) => ({ hour, count })).filter((x) => x.count > 0);
      return { summary, byPayment, series, byHour, topFrames, topFilters, rows: rows.slice(0, 50), allRows: rows };
    },
    getDiskUsage() {
      const now = Date.now();
      if (diskCache) {
        if (now - diskCacheTs > 30_000) refreshDiskUsageAsync();
        return { sessionsCount: db.sessions.length, ...diskCache };
      }
      const totalBytes = dirSizeBytes(sessionsDir);
      let freeDiskMB = null;
      try {
        if (typeof fs.statfsSync === 'function') {
          const st = fs.statfsSync(dataDir);
          if (st && Number.isFinite(st.bavail) && Number.isFinite(st.bsize)) {
            freeDiskMB = Math.round((st.bavail * st.bsize) / 1048576);
          }
        }
      } catch (_) {}
      diskCache = { totalBytes, totalMB: Number((totalBytes / 1048576).toFixed(2)), freeDiskMB };
      diskCacheTs = now;
      return { sessionsCount: db.sessions.length, ...diskCache };
    },
    cleanupSessions(olderThanDays = 0) {
      const days = Math.max(0, Number(olderThanDays) || 0), cutoff = days > 0 ? Date.now() - days * 86400000 : Infinity;
      const resolvedBase = path.resolve(sessionsDir);
      const kept = []; let removedCount = 0, freedBytes = 0;
      for (const s of db.sessions) {
        const ts = Date.parse(s.completedAt || s.createdAt || '') || 0;
        if (days === 0 || ts < cutoff) {
          const seg = path.basename(String(s.id || '')).trim();
          if (seg && seg !== '.' && seg !== '..') {
            const dir = path.resolve(resolvedBase, seg);
            if (dir.startsWith(resolvedBase + path.sep)) {
              freedBytes += dirSizeBytes(dir);
              if (fs.existsSync(dir)) try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
            }
          }
          removedCount += 1;
        } else kept.push(s);
      }
      if (days === 0 && fs.existsSync(sessionsDir)) {
        for (const ent of fs.readdirSync(sessionsDir)) {
          const p = path.join(sessionsDir, ent); freedBytes += dirSizeBytes(p);
          try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) {}
        }
      } else if (days > 0 && fs.existsSync(sessionsDir)) {
        const keptIds = new Set(kept.map((s) => path.basename(String(s.id || '')).trim()).filter(Boolean));
        const orphanCutoff = Date.now() - 3600_000;
        for (const ent of fs.readdirSync(sessionsDir)) {
          if (keptIds.has(ent)) continue;
          const p = path.resolve(resolvedBase, ent);
          if (!p.startsWith(resolvedBase + path.sep)) continue;
          try {
            const st = fs.statSync(p);
            if (st.mtimeMs < orphanCutoff) {
              freedBytes += st.isDirectory() ? dirSizeBytes(p) : st.size;
              fs.rmSync(p, { recursive: true, force: true });
            }
          } catch (_) {}
        }
      }
      db.sessions = kept; save();
      invalidateDiskCache();
      return { removedCount, freedBytes, remainingSessions: db.sessions.length };
    },
    getPeers: () => [...db.peers],
    addPeer({ url, boothId, boothName, pairingCode }) {
      const cleanUrl = String(url).replace(/\/+$/, '');
      const idx = db.peers.findIndex((p) => p.url === cleanUrl || (boothId && p.boothId === boothId));
      const item = { id: idx >= 0 ? db.peers[idx].id : (boothId || `peer-${crypto.randomBytes(2).toString('hex')}`), url: cleanUrl, boothId, boothName, pairingCode, addedAt: new Date().toISOString() };
      if (idx >= 0) db.peers[idx] = item; else db.peers.push(item);
      save(); return item;
    },
    removePeer(id) {
      const idx = db.peers.findIndex((p) => p.id === id);
      if (idx === -1) return null;
      const [removed] = db.peers.splice(idx, 1); save(); return removed;
    },
    addPrintJob(job) {
      const entry = { id: job.id || `pj-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, sessionId: job.sessionId || null, type: job.type || 'session', filePath: job.filePath || '', copies: Number(job.copies) || 1, mode: job.mode || 'mock', printerName: job.printerName || '', status: job.status || 'mock', error: job.error || null, createdAt: job.createdAt || new Date().toISOString() };
      db.printJobs.unshift(entry); if (db.printJobs.length > 100) db.printJobs.length = 100;
      save(); return entry;
    },
    getPrintJobs: (limit = 50) => db.printJobs.slice(0, Math.max(1, Number(limit) || 50)),
    getPrintJobById: (id) => db.printJobs.find((j) => j.id === id) || null,
    getCurrentShiftSummary() {
      const lastShift = db.shifts[0] || null;
      const lastClosedAt = lastShift?.closedAt || null;
      const now = new Date();
      const startOfDayIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).toISOString();
      const openedAt = lastClosedAt || startOfDayIso;
      const cutoffMs = Date.parse(openedAt) || 0;
      const stopIdx = lastShift?.lastSessionId ? db.ledger.findIndex((r) => r.id === lastShift.lastSessionId) : -1;
      const slice = stopIdx >= 0 ? db.ledger.slice(0, stopIdx) : db.ledger;
      const byPayment = {
        cash: { count: 0, revenue: 0 },
        transfer: { count: 0, revenue: 0 },
        free: { count: 0, revenue: 0 }
      };
      const summary = emptyTotals();
      let newestIncludedId = null;
      for (const r of slice) {
        if (stopIdx < 0) {
          const ts = Date.parse(r.completedAt || r.createdAt || '');
          if (Number.isNaN(ts)) continue;
          if (lastClosedAt ? ts <= cutoffMs : ts < cutoffMs) continue;
        }
        if (!newestIncludedId) newestIncludedId = r.id;
        const rev = Number(r.revenue) || 0;
        const cost = Number(r.cost) || 0;
        const prof = r.profit !== undefined ? Number(r.profit) : rev - cost;
        const pm = resolvePaymentMethod(r.paymentMethod, rev);
        summary.sessionsCount += 1;
        summary.printsCount += Number(r.printCount) || 0;
        summary.revenue += rev;
        summary.cost += cost;
        summary.profit += prof;
        byPayment[pm].count += 1;
        byPayment[pm].revenue += rev;
      }
      return { openedAt, ...summary, byPayment, lastSessionId: newestIncludedId || lastShift?.lastSessionId || null };
    },
    closeShift({ openingCash = 0, actualCash = null, note = '' } = {}) {
      const current = this.getCurrentShiftSummary();
      const nowIso = new Date().toISOString();
      const openVal = Math.max(0, Math.round(Number(openingCash) || 0));
      const expectedCash = openVal + current.byPayment.cash.revenue;
      const hasActual = actualCash !== null && actualCash !== undefined && actualCash !== '';
      const actualVal = hasActual ? Math.max(0, Math.round(Number(actualCash))) : null;
      const cashDiff = actualVal !== null ? actualVal - expectedCash : null;
      const shift = {
        id: `shift-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        openedAt: current.openedAt,
        closedAt: nowIso,
        lastSessionId: current.lastSessionId || null,
        openingCash: openVal,
        expectedCash,
        actualCash: actualVal,
        cashDiff,
        sessionsCount: current.sessionsCount,
        printsCount: current.printsCount,
        revenue: current.revenue,
        cost: current.cost,
        profit: current.profit,
        byPayment: current.byPayment,
        note: String(note || '').trim().slice(0, 200)
      };
      db.shifts.unshift(shift);
      if (db.shifts.length > 500) db.shifts.length = 500;
      save();
      return shift;
    },
    getShifts: (limit = 30) => db.shifts.slice(0, Math.max(1, Number(limit) || 30))
  };
}

module.exports = { STARTER_FRAME_SPECS, getLocalDateString, createStorage };