const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { once } = require('events');
const sharp = require('sharp');
const { CANVAS_WIDTH, CANVAS_HEIGHT, LAYOUTS } = require('./layouts');

let ffmpegCache = null;

function resetFfmpegCache() {
  ffmpegCache = null;
}

function getCachedFfmpeg() {
  return ffmpegCache;
}

async function detectFfmpeg() {
  if (ffmpegCache) return ffmpegCache;
  const res = await new Promise((resolve) => {
    execFile('ffmpeg', ['-version'], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
      if (err) return resolve({ available: false, version: null });
      const firstLine = String(stdout || '').split(/\r?\n/)[0] || '';
      const m = firstLine.match(/ffmpeg\s+version\s+(\S+)/i);
      resolve({ available: true, version: m ? m[1] : 'installed' });
    });
  });
  ffmpegCache = res;
  return res;
}

async function encodeFramedLiveMp4({
  shotClips,
  photos = [],
  layoutId = '4-grid',
  filterId = 'natural',
  filterTuning,
  stampDate = false,
  framePath,
  overlayBuffer = null,
  outputPath,
  width = 400,
  fps = 12,
  holdFrames = 10,
  lowRamMode = true,
  compositorHelpers = null
}) {
  const probe = await detectFfmpeg();
  if (!probe.available) {
    return { ok: false, skipped: true, reason: 'ffmpeg_not_found' };
  }
  const hasClips = Array.isArray(shotClips) && shotClips.some((c) => Array.isArray(c) && c.length > 0);
  const hasPhotos = Array.isArray(photos) && photos.length > 0;
  if ((!hasClips && !hasPhotos) || !outputPath) {
    return { ok: false, skipped: true, reason: 'missing_inputs' };
  }

  const { applyFilter, buildDateStampSvg } = compositorHelpers || require('./compositor');
  const layout = LAYOUTS[layoutId] || LAYOUTS['4-grid'];
  const targetW = Math.max(240, Math.min(lowRamMode ? 400 : 540, Number(width) || 400));
  const vidW = targetW & ~1;
  const vidH = Math.max(240, Math.round(vidW * (CANVAS_HEIGHT / CANVAS_WIDTH)) & ~1);
  const scale = vidW / CANVAS_WIDTH;

  const frameOverlay = framePath && fs.existsSync(framePath)
    ? await sharp(framePath).ensureAlpha().resize(vidW, vidH, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true })
    : null;
  const dateOverlay = stampDate
    ? await sharp(buildDateStampSvg(layoutId)).ensureAlpha().resize(vidW, vidH, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true })
    : null;
  const stickerOverlay = overlayBuffer && overlayBuffer.length > 0
    ? await sharp(overlayBuffer).ensureAlpha().resize(vidW, vidH, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true })
    : null;

  const maxClipLen = hasClips
    ? shotClips.reduce((m, arr) => (Array.isArray(arr) ? Math.max(m, arr.length) : m), 0)
    : 0;
  const maxFrames = lowRamMode ? 12 : 18;
  const motionFrames = Math.max(2, Math.min(maxFrames, maxClipLen || 2));
  const shotTotal = Math.max(1, hasPhotos ? photos.length : shotClips.length);

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const args = [
    '-y',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    '-s', `${vidW}x${vidH}`,
    '-r', String(Math.max(6, Math.min(24, Number(fps) || 12))),
    '-i', 'pipe:0',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '24',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    '-an',
    outputPath
  ];

  const child = spawn('ffmpeg', args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  let stderrBuf = '';
  child.stderr.on('data', (d) => {
    if (stderrBuf.length < 2048) stderrBuf += String(d);
  });

  let timedOut = false;
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    try { child.kill('SIGKILL'); } catch (_) {}
  }, 35000);
  if (typeof timeoutTimer.unref === 'function') timeoutTimer.unref();

  const closePromise = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      if (timedOut) reject(new Error('ffmpeg timed out'));
      else if (code !== 0) reject(new Error(stderrBuf.trim() || `ffmpeg exited with code ${code}`));
      else resolve();
    });
  });

  const writeFrame = async (buf) => {
    if (child.killed || child.stdin.destroyed) return;
    const ok = child.stdin.write(buf);
    if (!ok) await once(child.stdin, 'drain');
  };

  try {
    let lastFrameData = null;
    for (let t = 0; t < motionFrames; t += 1) {
      if (timedOut) break;
      const slotComposites = (await Promise.all(layout.slots.map(async (slot) => {
        const idx = slot.shotIndex % shotTotal;
        const clipArr = Array.isArray(shotClips?.[idx]) && shotClips[idx].length > 0 ? shotClips[idx] : null;
        const clipFrameIdx = clipArr ? Math.min(t, clipArr.length - 1) : -1;
        const src = clipArr ? clipArr[clipFrameIdx] : (hasPhotos ? photos[idx % photos.length] : null);
        if (!src) return null;

        const left = Math.round(slot.x * scale);
        const top = Math.round(slot.y * scale);
        const slotW = Math.max(1, Math.round(slot.width * scale));
        const slotH = Math.max(1, Math.round(slot.height * scale));
        const { data: slotData, info } = await applyFilter(
          sharp(src).rotate().resize(slotW, slotH, { fit: 'cover', position: 'centre' }),
          filterId,
          filterTuning
        ).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        return { input: slotData, raw: { width: info.width, height: info.height, channels: info.channels }, left, top, blend: 'over' };
      }))).filter(Boolean);

      const composites = [...slotComposites];
      if (frameOverlay) {
        composites.push({ input: frameOverlay.data, raw: { width: frameOverlay.info.width, height: frameOverlay.info.height, channels: frameOverlay.info.channels }, left: 0, top: 0, blend: 'over' });
      }
      if (stickerOverlay) {
        composites.push({ input: stickerOverlay.data, raw: { width: stickerOverlay.info.width, height: stickerOverlay.info.height, channels: stickerOverlay.info.channels }, left: 0, top: 0, blend: 'over' });
      }
      if (dateOverlay) {
        composites.push({ input: dateOverlay.data, raw: { width: dateOverlay.info.width, height: dateOverlay.info.height, channels: dateOverlay.info.channels }, left: 0, top: 0, blend: 'over' });
      }

      const { data } = await sharp({
        create: { width: vidW, height: vidH, channels: 4, background: '#ffffff' }
      }).composite(composites).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

      lastFrameData = data;
      await writeFrame(data);
    }

    const extraHold = Math.max(0, Math.min(18, Number(holdFrames) || 8));
    if (lastFrameData) {
      for (let h = 0; h < extraHold; h += 1) {
        if (timedOut) break;
        await writeFrame(lastFrameData);
      }
    }
    child.stdin.end();
    await closePromise;
    return { ok: true, width: vidW, height: vidH, frameCount: motionFrames + extraHold, outputPath };
  } catch (err) {
    try { child.kill('SIGKILL'); } catch (_) {}
    try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch (_) {}
    return { ok: false, skipped: false, error: err.message };
  } finally {
    clearTimeout(timeoutTimer);
  }
}

module.exports = { detectFfmpeg, resetFfmpegCache, getCachedFfmpeg, encodeFramedLiveMp4 };
