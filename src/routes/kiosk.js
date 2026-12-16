const fs = require('fs');
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');

const { LAYOUTS, FILTERS, getLayout, getFilter } = require('../layouts');

function mountKioskRoutes(app, ctx) {
  const {
    publicDir, storage, stateMachine, configManager, printer, compositor,
    uploadPhotos, multerWrap, safePath, isSafeSeg, fail, sendErr,
    detectExt, buildWifiQr, defaultPriceForCopies, allowedPaymentMethods,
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
            shotClips, photos: rawPaths, layoutId, filterId, filterTuning,
            stampDate: cfg.stampDate !== false, framePath: validFramePath,
            outputPath: gifPath, width: cfg.gifWidth || 480, frameDelayMs: 75, holdDelayMs: 900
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
        photoUrl: `/media/sessions/${sessionId}/photo.png`, gifUrl: cfg.gifEnabled !== false ? `/media/sessions/${sessionId}/animation.gif` : null,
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
}

module.exports = { mountKioskRoutes };
