const fs = require('fs');
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');

const { LAYOUTS, FILTERS, getLayout, getFilter } = require('../layouts');

function readFileBuf(f) {
  if (!f) return null;
  if (f.buffer && f.buffer.length) return f.buffer;
  if (f.path && fs.existsSync(f.path)) return fs.readFileSync(f.path);
  return null;
}

function cleanupUploadedFiles(filesObj) {
  if (!filesObj || typeof filesObj !== 'object') return;
  for (const arr of Object.values(filesObj)) {
    if (!Array.isArray(arr)) continue;
    for (const f of arr) {
      if (f?.path) try { if (fs.existsSync(f.path)) fs.unlinkSync(f.path); } catch (_) {}
    }
  }
}

function mountKioskRoutes(app, ctx) {
  const qrCache = new Map();
  const {
    publicDir, storage, stateMachine, configManager, printer, compositor,
    uploadPhotos, multerWrap, safePath, isSafeSeg, fail, sendErr,
    detectExt, buildWifiQr, buildZipBuffer, defaultPriceForCopies, allowedPaymentMethods,
    getNet, getPublicStatePayload, listFrames, executePrint, syncState, syncDash
  } = ctx;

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
    const net = getNet(), cfg = configManager.get();
    res.json({ ok: true, version: '8.5.0', state: stateMachine.getState(), lanIp: net.lanIp, port: net.port, printMode: cfg.printMode, lowRamMode: cfg.lowRamMode !== false });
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

  app.post('/api/sessions/:id/complete', ensureCanComplete, multerWrap(uploadPhotos.fields([{ name: 'photos', maxCount: 6 }, { name: 'clips', maxCount: 150 }, { name: 'overlay', maxCount: 1 }])), async (req, res) => {
    try {
      const sessionId = req.params.id, files = Array.isArray(req.files?.photos) ? req.files.photos : [];
      const photoBufs = files.map(readFileBuf);
      const frameId = req.body.frameId ? String(req.body.frameId).trim() : '';
      let frame = frameId ? storage.getFrameById(frameId) : null;
      if (frameId && !frame) return fail(res, 400, 'ไม่พบกรอบรูปที่เลือก');
      const layoutId = (req.body.layout ? String(req.body.layout).trim() : '') || frame?.layout || '4-grid';
      const layout = getLayout(layoutId);
      if (!layout) return fail(res, 400, 'รูปแบบเลย์เอาต์ไม่ถูกต้อง');
      const expectedCount = layout.photoCount || 4;
      if (files.length !== expectedCount || photoBufs.some((b) => !b?.length)) {
        return fail(res, 400, `กรุณาถ่ายภาพให้ครบ ${expectedCount} ช็อต`);
      }
      if (!frame) frame = storage.getFrames({ activeOnly: true }).find((f) => f.layout === layoutId) || null;
      const filterId = getFilter(req.body.filter ? String(req.body.filter).trim() : 'natural').id;
      const overlayFile = Array.isArray(req.files?.overlay) ? req.files.overlay[0] : null;
      const rawOverlay = readFileBuf(overlayFile);
      const overlayBuffer = rawOverlay && rawOverlay.length >= 8 && rawOverlay[0] === 0x89 && rawOverlay[1] === 0x50 ? rawOverlay : null;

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
            shotClips.push(c > 0 ? clipFiles.slice(offset, offset + c).map(readFileBuf).filter((b) => b?.length) : []);
            offset += c;
          }
        } else {
          const perShot = Math.max(1, Math.floor(clipFiles.length / expectedCount));
          let offset = 0;
          for (let i = 0; i < expectedCount; i += 1) {
            const end = i === expectedCount - 1 ? clipFiles.length : offset + perShot;
            shotClips.push(clipFiles.slice(offset, end).map(readFileBuf).filter((b) => b?.length));
            offset = end;
          }
        }
      }
      const hasShotClips = shotClips.some((arr) => arr.length > 0);

      let activeSession;
      try { activeSession = stateMachine.startProcessing(sessionId); syncState(); } catch (err) { return sendErr(res, err); }
      const cfg = configManager.get(), net = getNet(), sessionDir = safePath(storage.sessionsDir, sessionId);
      if (!sessionDir) { stateMachine.abortProcessing(sessionId); return fail(res, 400, 'รหัสรอบถ่ายไม่ถูกต้อง'); }

      const photoPath = path.join(sessionDir, 'photo.png');
      const gifPath = path.join(sessionDir, 'animation.gif');
      const mp4Path = path.join(sessionDir, 'animation.mp4');
      const thumbPath = path.join(sessionDir, 'thumb.jpg');
      const rawFilenames = [], rawPaths = [];
      const lowRamMode = cfg.lowRamMode !== false;
      let mp4Generated = false;
      try {
        fs.mkdirSync(sessionDir, { recursive: true });
        for (let i = 0; i < files.length; i += 1) {
          const buf = photoBufs[i];
          const rawName = `raw-${i + 1}${detectExt(buf, files[i].mimetype)}`, rp = path.join(sessionDir, rawName);
          fs.writeFileSync(rp, buf);
          rawFilenames.push(rawName); rawPaths.push(rp);
        }
        const fp = frame ? path.join(storage.framesDir, frame.filename) : null;
        const validFramePath = fp && fs.existsSync(fp) ? fp : null;
        const filterTuning = { brightness: cfg.filterBrightness, contrast: cfg.filterContrast, saturation: cfg.filterSaturation };
        await compositor.compositeA6({ photos: rawPaths, layoutId, filterId, filterTuning, stampDate: cfg.stampDate !== false, framePath: validFramePath, overlayBuffer, outputPath: photoPath });
        if (cfg.gifEnabled !== false) {
          const effectiveGifWidth = lowRamMode ? Math.min(cfg.gifWidth || 400, 400) : (cfg.gifWidth || 480);
          if (hasShotClips) {
            await compositor.generateFramedLiveGif({
              shotClips, photos: rawPaths, layoutId, filterId, filterTuning,
              stampDate: cfg.stampDate !== false, framePath: validFramePath, overlayBuffer,
              outputPath: gifPath, width: effectiveGifWidth, frameDelayMs: 75, holdDelayMs: 900, lowRamMode
            });
          } else {
            await compositor.generateGif({ photos: rawPaths, filterId, filterTuning, outputPath: gifPath, width: effectiveGifWidth, delayMs: cfg.gifDelayMs || 650 });
          }
          if (cfg.featureMp4Video !== false && typeof compositor.encodeFramedLiveMp4 === 'function') {
            const mp4Res = await compositor.encodeFramedLiveMp4({
              shotClips, photos: rawPaths, layoutId, filterId, filterTuning,
              stampDate: cfg.stampDate !== false, framePath: validFramePath, overlayBuffer,
              outputPath: mp4Path, width: effectiveGifWidth, fps: 12, holdFrames: 10, lowRamMode
            });
            mp4Generated = Boolean(mp4Res && mp4Res.ok && fs.existsSync(mp4Path));
          }
        }
        await compositor.generateThumbnail({ inputPath: photoPath, outputPath: thumbPath, width: 320 });
      } catch (err) {
        try { stateMachine.abortProcessing(sessionId); } catch (_) {}
        syncState();
        return fail(res, 500, `ประมวลผลรูปภาพไม่สำเร็จ: ${err.message}`);
      }

      const curSnap = stateMachine.getSnapshot();
      if (curSnap.state !== stateMachine.STATES.PROCESSING || curSnap.activeSession?.id !== sessionId) {
        return fail(res, 409, 'รอบถ่ายถูกยกเลิกหรือรีเซ็ตระหว่างประมวลผล');
      }

      try {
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
        const paymentMethod = allowedPaymentMethods.has(activeSession.paymentMethod) ? activeSession.paymentMethod : (revenue === 0 ? 'free' : 'cash');
        const cost = printCount * (Number(cfg.costPerPrint) || 0);
        const sessionRecord = {
          id: sessionId, boothId: cfg.boothId, createdAt: activeSession.createdAt, completedAt: new Date().toISOString(),
          layout: layoutId, filter: filterId, frameId: frame?.id || null, frameName: frame?.name || 'ไม่ใช้กรอบ',
          copiesRequested: activeSession.copies, printCount, revenue, cost, profit: revenue - cost, paymentMethod, printMode: cfg.printMode,
          photoUrl: `/media/sessions/${sessionId}/photo.png`,
          gifUrl: cfg.gifEnabled !== false ? `/media/sessions/${sessionId}/animation.gif` : null,
          mp4Url: mp4Generated ? `/media/sessions/${sessionId}/animation.mp4` : null,
          thumbUrl: `/media/sessions/${sessionId}/thumb.jpg`, rawFilenames,
          rawUrls: rawFilenames.map((n) => `/media/sessions/${sessionId}/${n}`), qrDataUrl, downloadUrl,
          wifiSsid: cfg.wifiSsid || '', wifiQrDataUrl
        };
        const postSnap = stateMachine.getSnapshot();
        if (postSnap.state !== stateMachine.STATES.PROCESSING || postSnap.activeSession?.id !== sessionId) {
          return fail(res, 409, 'รอบถ่ายถูกยกเลิกหรือรีเซ็ตระหว่างประมวลผล');
        }
        const savedSession = storage.addSession(sessionRecord);
        stateMachine.finishResult(sessionId, cfg.autoLockSeconds, savedSession);
        syncState(); syncDash();
        return res.json({ ok: true, session: savedSession, printResult: finalPrint, autoLockSeconds: cfg.autoLockSeconds });
      } catch (err) {
        const errSnap = stateMachine.getSnapshot();
        if (errSnap.state === stateMachine.STATES.PROCESSING && errSnap.activeSession?.id === sessionId) {
          try { stateMachine.abortProcessing(sessionId); } catch (_) {}
          syncState();
        }
        return fail(res, 500, `บันทึกรอบถ่ายไม่สำเร็จ: ${err.message}`);
      }
    } finally {
      cleanupUploadedFiles(req.files);
    }
  });

  app.post('/api/sessions/:id/finish', (req, res) => {
    try { stateMachine.completeToStandby(req.params.id); syncState(); res.json({ ok: true, state: stateMachine.getState() }); }
    catch (err) { sendErr(res, err); }
  });

  app.post('/api/sessions/:id/extend', (req, res) => {
    if (configManager.get().featureResultExtend === false) {
      return fail(res, 403, 'ฟีเจอร์ต่อเวลาหน้าผลลัพธ์ถูกปิดใช้งานอยู่');
    }
    try {
      const addSec = req.body?.seconds !== undefined ? Number(req.body.seconds) : 30;
      const r = stateMachine.extendResult(req.params.id, addSec, 180);
      syncState();
      return res.json({ ok: true, state: r.state, remainingSeconds: r.remainingSeconds });
    } catch (err) {
      return sendErr(res, err);
    }
  });

  app.get('/api/sessions/:id/public', async (req, res) => {
    const s = storage.getSessionById(req.params.id);
    if (!s) return fail(res, 404, 'ไม่พบข้อมูลรูปภาพของรอบนี้');
    const cfg = configManager.get(), net = getNet();
    const downloadUrl = s.downloadUrl || `http://${net.lanIp}:${net.port}/download/${s.id}`;
    const cacheKey = `${s.id}|${downloadUrl}|${cfg.wifiSsid || ''}|${cfg.wifiPassword || ''}`;
    let qrs = qrCache.get(cacheKey);
    if (!qrs) {
      const qrDataUrl = s.qrDataUrl || await QRCode.toDataURL(downloadUrl, { margin: 2, width: 320 });
      const wifiSsid = s.wifiSsid || cfg.wifiSsid || '';
      const wifiQrDataUrl = s.wifiQrDataUrl || (wifiSsid ? await QRCode.toDataURL(buildWifiQr(wifiSsid, cfg.wifiPassword || ''), { margin: 2, width: 240 }) : null);
      qrs = { qrDataUrl, wifiQrDataUrl, wifiSsid };
      qrCache.set(cacheKey, qrs);
      if (qrCache.size > 20) qrCache.delete(qrCache.keys().next().value);
    }
    return res.json({
      id: s.id, createdAt: s.createdAt, layout: s.layout, filter: s.filter, frameName: s.frameName,
      photoUrl: s.photoUrl, gifUrl: s.gifUrl, mp4Url: s.mp4Url || null, rawUrls: s.rawUrls,
      qrDataUrl: qrs.qrDataUrl, downloadUrl, wifiSsid: qrs.wifiSsid, wifiQrDataUrl: qrs.wifiQrDataUrl,
      shopName: cfg.shopName, socialHandle: cfg.socialHandle || '', socialHashtag: cfg.socialHashtag || ''
    });
  });

  app.get('/api/sessions/:id/download/zip', (req, res) => {
    if (!isSafeSeg(req.params.id)) return fail(res, 400, 'รหัสรอบถ่ายไม่ถูกต้อง');
    const s = storage.getSessionById(req.params.id);
    if (!s) return fail(res, 404, 'ไม่พบรอบถ่ายที่ต้องการดาวน์โหลด');
    const entries = [];
    const addFile = (relName, zipName) => {
      const fp = relName ? safePath(storage.sessionsDir, s.id, relName) : null;
      if (fp && fs.existsSync(fp)) entries.push({ name: zipName, data: fs.readFileSync(fp) });
    };
    addFile('photo.png', `baan-krob-${s.id}-A6.png`);
    addFile('animation.gif', `baan-krob-${s.id}-live.gif`);
    addFile('animation.mp4', `baan-krob-${s.id}-live.mp4`);
    if (Array.isArray(s.rawFilenames)) {
      s.rawFilenames.forEach((rawName, idx) => {
        const ext = path.extname(rawName) || '.jpg';
        addFile(rawName, `raw-shots/shot-${idx + 1}${ext}`);
      });
    }
    if (!entries.length) return fail(res, 404, 'ไม่พบไฟล์สำหรับดาวน์โหลด');
    const zipBuf = buildZipBuffer(entries);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="baan-krob-${s.id}-all.zip"`);
    return res.send(zipBuf);
  });

  app.get('/api/sessions/:id/download/:type', (req, res) => {
    if (!isSafeSeg(req.params.id)) return fail(res, 400, 'รหัสรอบถ่ายไม่ถูกต้อง');
    const s = storage.getSessionById(req.params.id);
    if (!s) return fail(res, 404, 'ไม่พบรอบถ่ายที่ต้องการดาวน์โหลด');
    const t = req.params.type;
    let target = null, dlName = null;
    if (t === 'photo') { target = 'photo.png'; dlName = `baan-krob-${s.id}.png`; }
    else if (t === 'gif') { target = 'animation.gif'; dlName = `baan-krob-${s.id}.gif`; }
    else if (t === 'mp4') { target = 'animation.mp4'; dlName = `baan-krob-${s.id}.mp4`; }
    else if (/^raw[1-6]$/.test(t)) {
      const i = Number(t.slice(3)) - 1;
      target = Array.isArray(s.rawFilenames) ? s.rawFilenames[i] : null;
      if (target) dlName = `baan-krob-${s.id}-shot${i + 1}${path.extname(target) || '.jpg'}`;
    } else return fail(res, 400, 'ประเภทไฟล์ไม่ถูกต้อง');
    const fp = target ? safePath(storage.sessionsDir, s.id, target) : null;
    return fp && fs.existsSync(fp) ? res.download(fp, dlName) : fail(res, 404, 'ไม่พบไฟล์สำหรับดาวน์โหลด');
  });
}

module.exports = { mountKioskRoutes };
