const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { GIFEncoder, quantize, applyPalette } = require('gifenc');
const { CANVAS_WIDTH, CANVAS_HEIGHT, DPI, LAYOUTS } = require('./layouts');
const videoEncoder = require('./videoEncoder');

const ensureDir = (p) => fs.mkdirSync(path.dirname(p), { recursive: true });
const frameRawCache = new Map();
let currentLowRamMode = true;

function configureMemoryProfile(lowRamMode = true) {
  currentLowRamMode = Boolean(lowRamMode);
  try {
    sharp.cache({ memory: currentLowRamMode ? 24 : 64, files: 0, items: currentLowRamMode ? 12 : 32 });
    sharp.concurrency(currentLowRamMode ? 1 : 2);
  } catch (_) {}
  if (currentLowRamMode && frameRawCache.size > 4) frameRawCache.clear();
  return { lowRamMode: currentLowRamMode };
}

configureMemoryProfile(true);

async function loadCachedFrameRaw(framePath, targetW, targetH) {
  if (!framePath || !fs.existsSync(framePath)) return null;
  let mtimeMs = 0;
  try { mtimeMs = Math.round(fs.statSync(framePath).mtimeMs || 0); } catch (_) {}
  const key = `${framePath}:${mtimeMs}:${targetW}x${targetH}`;
  if (frameRawCache.has(key)) {
    const val = frameRawCache.get(key);
    frameRawCache.delete(key);
    frameRawCache.set(key, val);
    return val;
  }
  const meta = await sharp(framePath).metadata();
  let fp = sharp(framePath).ensureAlpha();
  if (meta.width !== targetW || meta.height !== targetH) fp = fp.resize(targetW, targetH, { fit: 'fill' });
  const rawObj = await fp.raw().toBuffer({ resolveWithObject: true });
  frameRawCache.set(key, rawObj);
  if (frameRawCache.size > 4) {
    const oldestKey = frameRawCache.keys().next().value;
    frameRawCache.delete(oldestKey);
  }
  return rawObj;
}

function applyFilter(pipeline, filterId, tuning = {}) {
  const b = Number.isFinite(Number(tuning.brightness)) ? Number(tuning.brightness) : 1.03;
  const c = Number.isFinite(Number(tuning.contrast)) ? Number(tuning.contrast) : 1.0;
  const s = Number.isFinite(Number(tuning.saturation)) ? Number(tuning.saturation) : 1.06;

  let out = pipeline.toColorspace('srgb');
  if (filterId === 'zine-bw') {
    const zc = Math.round(1.45 * c * 100) / 100;
    return out.grayscale().modulate({ brightness: b }).linear(zc, -(128 * (zc - 1)));
  }
  if (filterId === 'soft-glow') {
    const gc = Math.round(0.95 * c * 100) / 100;
    return out.modulate({ brightness: b * 1.06, saturation: s })
      .recomb([[1.04, 0.02, 0.01], [0.01, 1.02, 0.02], [0.01, 0.02, 1.05]])
      .linear(gc, 8);
  }
  if (filterId === 'vintage') {
    out = out.modulate({ brightness: b, saturation: Math.max(0.2, s * 0.77) })
      .recomb([[1.08, 0.08, 0.02], [0.02, 0.99, 0.01], [0.0, 0.02, 0.86]]);
  } else {
    out = out.modulate({ brightness: b, saturation: s });
  }
  if (Math.abs(c - 1) > 0.01) out = out.linear(c, -(128 * (c - 1)));
  return out;
}

function buildDateStampSvg(layoutId = '4-grid') {
  const d = new Date();
  const label = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  const font = "'Consolas','Courier New',monospace";
  const textEls = layoutId === 'dual-strip'
    ? [310, 930]
      .map((x) => `<text x="${x}" y="1714" text-anchor="middle" font-family="${font}" font-size="16" font-weight="bold" letter-spacing="1.5" fill="#2c2420" stroke="#ffffff" stroke-width="3" paint-order="stroke" opacity="0.82">${label}</text>`)
      .join('\n    ')
    : `<text x="1140" y="1703" text-anchor="end" font-family="${font}" font-size="19" font-weight="bold" letter-spacing="1.5" fill="#2c2420" stroke="#ffffff" stroke-width="3.5" paint-order="stroke" opacity="0.82">${label}</text>`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}">
    ${textEls}
  </svg>`);
}

async function compositeA6({ photos, layoutId = '4-grid', filterId = 'natural', filterTuning, stampDate = false, framePath, overlayBuffer = null, outputPath }) {
  if (!Array.isArray(photos) || !photos.length || !outputPath) throw new Error('compositeA6 requires photos and outputPath');
  const layout = LAYOUTS[layoutId] || LAYOUTS['4-grid'];
  const cache = new Map();
  const composites = [];
  for (const slot of layout.slots) {
    const idx = slot.shotIndex % photos.length;
    const key = `${idx}:${slot.width}x${slot.height}:${filterId}`;
    let slotRaw = cache.get(key);
    if (!slotRaw) {
      slotRaw = await applyFilter(sharp(photos[idx]).rotate().resize(slot.width, slot.height, { fit: 'cover', position: 'centre' }), filterId, filterTuning)
        .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      cache.set(key, slotRaw);
    }
    composites.push({ input: slotRaw.data, raw: { width: slotRaw.info.width, height: slotRaw.info.height, channels: slotRaw.info.channels }, left: slot.x, top: slot.y, blend: 'over' });
  }
  const frameObj = await loadCachedFrameRaw(framePath, CANVAS_WIDTH, CANVAS_HEIGHT);
  if (frameObj) {
    composites.push({ input: frameObj.data, raw: { width: frameObj.info.width, height: frameObj.info.height, channels: frameObj.info.channels }, left: 0, top: 0, blend: 'over' });
  }
  if (overlayBuffer && overlayBuffer.length > 0) {
    const ov = await sharp(overlayBuffer).ensureAlpha().resize(CANVAS_WIDTH, CANVAS_HEIGHT, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
    composites.push({ input: ov.data, raw: { width: ov.info.width, height: ov.info.height, channels: ov.info.channels }, left: 0, top: 0, blend: 'over' });
  }
  if (stampDate) composites.push({ input: buildDateStampSvg(layoutId), left: 0, top: 0, blend: 'over' });
  ensureDir(outputPath);
  await sharp({ create: { width: CANVAS_WIDTH, height: CANVAS_HEIGHT, channels: 4, background: '#ffffff' } })
    .composite(composites).withMetadata({ density: DPI }).png().toFile(outputPath);
  cache.clear();
  return { width: CANVAS_WIDTH, height: CANVAS_HEIGHT, dpi: DPI, outputPath };
}

async function generateGif({ photos, filterId = 'natural', filterTuning, outputPath, width = 400, height, delayMs = 650 }) {
  if (!Array.isArray(photos) || !photos.length || !outputPath) throw new Error('generateGif requires photos and outputPath');
  const w = Math.max(64, Math.min(1200, Math.round(Number(width) || 400)));
  const h = Math.max(64, Math.min(1600, Math.round(Number(height) || Math.round(w * 0.75))));
  ensureDir(outputPath);
  const gif = GIFEncoder();
  for (let i = 0; i < photos.length; i += 1) {
    const { data } = await applyFilter(sharp(photos[i]).rotate().resize(w, h, { fit: 'cover', position: 'centre' }), filterId, filterTuning)
      .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const palette = quantize(data, 256);
    gif.writeFrame(applyPalette(data, palette), w, h, { palette, delay: delayMs, repeat: i === 0 ? 0 : undefined });
  }
  gif.finish();
  fs.writeFileSync(outputPath, Buffer.from(gif.bytes()));
  return { width: w, height: h, frameCount: photos.length, outputPath };
}

function buildSharedGifPalette(framesData, maxColors = 256) {
  const finalFrame = framesData[framesData.length - 1];
  if (framesData.length <= 1) return quantize(finalFrame, maxColors);
  const totalPixels = Math.floor(finalFrame.length / 4);
  const samplesPerPrev = Math.min(4096, totalPixels);
  const prevCount = framesData.length - 1;
  const combined = new Uint8Array(finalFrame.length + prevCount * samplesPerPrev * 4);
  combined.set(finalFrame, 0);
  let writeOffset = finalFrame.length;
  const stride = Math.max(1, Math.floor(totalPixels / samplesPerPrev));
  for (let t = 0; t < prevCount; t += 1) {
    const src = framesData[t];
    for (let p = 0, copied = 0; p < totalPixels && copied < samplesPerPrev; p += stride, copied += 1) {
      const si = p * 4;
      combined[writeOffset] = src[si];
      combined[writeOffset + 1] = src[si + 1];
      combined[writeOffset + 2] = src[si + 2];
      combined[writeOffset + 3] = src[si + 3];
      writeOffset += 4;
    }
  }
  return quantize(combined.subarray(0, writeOffset), maxColors);
}

async function generateFramedLiveGif({
  shotClips,
  photos = [],
  layoutId = '4-grid',
  filterId = 'natural',
  filterTuning,
  stampDate = false,
  framePath,
  overlayBuffer = null,
  outputPath,
  width = 480,
  frameDelayMs = 75,
  holdDelayMs = 900,
  lowRamMode = false
}) {
  const hasClips = Array.isArray(shotClips) && shotClips.some((c) => Array.isArray(c) && c.length > 0);
  const hasPhotos = Array.isArray(photos) && photos.length > 0;
  if ((!hasClips && !hasPhotos) || !outputPath) {
    throw new Error('generateFramedLiveGif requires shotClips or photos, and outputPath');
  }

  const layout = LAYOUTS[layoutId] || LAYOUTS['4-grid'];
  const gifW = Math.max(320, Math.min(lowRamMode ? 400 : 540, Number(width) || 400));
  const gifH = Math.round(gifW * (CANVAS_HEIGHT / CANVAS_WIDTH));
  const scale = gifW / CANVAS_WIDTH;

  const frameOverlay = await loadCachedFrameRaw(framePath, gifW, gifH);
  const stickerOverlay = overlayBuffer && overlayBuffer.length > 0
    ? await sharp(overlayBuffer).ensureAlpha().resize(gifW, gifH, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true })
    : null;
  const dateOverlay = stampDate
    ? await sharp(buildDateStampSvg(layoutId)).ensureAlpha().resize(gifW, gifH, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true })
    : null;

  const maxClipLen = hasClips
    ? shotClips.reduce((m, arr) => (Array.isArray(arr) ? Math.max(m, arr.length) : m), 0)
    : 0;
  const capFrames = lowRamMode ? 12 : 20;
  const frameCount = Math.max(2, Math.min(capFrames, maxClipLen || 2));
  const shotTotal = Math.max(1, hasPhotos ? photos.length : shotClips.length);

  ensureDir(outputPath);
  const gif = GIFEncoder();
  const slotCache = new Map();
  const framesData = [];

  for (let t = 0; t < frameCount; t += 1) {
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
      const cacheKey = `${idx}:${clipFrameIdx}:${slotW}x${slotH}`;
      let slotPromise = slotCache.get(cacheKey);
      if (!slotPromise) {
        slotPromise = applyFilter(
          sharp(src).rotate().resize(slotW, slotH, { fit: 'cover', position: 'centre' }),
          filterId,
          filterTuning
        ).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        slotCache.set(cacheKey, slotPromise);
      }
      const { data: slotData, info } = await slotPromise;
      return { input: slotData, raw: { width: info.width, height: info.height, channels: info.channels }, left, top, blend: 'over' };
    }))).filter(Boolean);

    const composites = [...slotComposites];
    if (frameOverlay) {
      composites.push({
        input: frameOverlay.data,
        raw: { width: frameOverlay.info.width, height: frameOverlay.info.height, channels: frameOverlay.info.channels },
        left: 0,
        top: 0,
        blend: 'over'
      });
    }
    if (stickerOverlay) {
      composites.push({
        input: stickerOverlay.data,
        raw: { width: stickerOverlay.info.width, height: stickerOverlay.info.height, channels: stickerOverlay.info.channels },
        left: 0,
        top: 0,
        blend: 'over'
      });
    }
    if (dateOverlay) {
      composites.push({
        input: dateOverlay.data,
        raw: { width: dateOverlay.info.width, height: dateOverlay.info.height, channels: dateOverlay.info.channels },
        left: 0,
        top: 0,
        blend: 'over'
      });
    }

    const { data } = await sharp({
      create: { width: gifW, height: gifH, channels: 4, background: '#ffffff' }
    })
      .composite(composites)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    framesData.push(data);
  }
  slotCache.clear();

  const palette = buildSharedGifPalette(framesData, 256);
  for (let t = 0; t < frameCount; t += 1) {
    const delay = t === frameCount - 1 ? holdDelayMs : frameDelayMs;
    gif.writeFrame(applyPalette(framesData[t], palette), gifW, gifH, {
      palette: t === 0 ? palette : undefined,
      delay,
      repeat: t === 0 ? 0 : undefined
    });
  }

  gif.finish();
  fs.writeFileSync(outputPath, Buffer.from(gif.bytes()));
  return { width: gifW, height: gifH, frameCount, outputPath };
}

async function encodeFramedLiveMp4(opts) {
  return videoEncoder.encodeFramedLiveMp4({
    ...(opts || {}),
    compositorHelpers: { applyFilter, buildDateStampSvg }
  });
}

async function generateThumbnail({ inputPath, outputPath, width = 320 }) {
  if (!inputPath || !outputPath) throw new Error('generateThumbnail requires inputPath and outputPath');
  ensureDir(outputPath);
  await sharp(inputPath).rotate().resize(width, null, { withoutEnlargement: true }).jpeg({ quality: 82 }).toFile(outputPath);
  return { outputPath, width };
}

async function validateFramePng(buffer, layoutId = '4-grid') {
  let meta;
  try { meta = await sharp(buffer).metadata(); } catch (_) { return { valid: false, error: 'ไฟล์ภาพไม่ถูกต้องหรือเสียหาย' }; }
  if (meta.format !== 'png') return { valid: false, error: 'ไฟล์ต้องเป็น PNG เท่านั้น' };

  const layout = LAYOUTS[layoutId] || LAYOUTS['4-grid'];
  const { data } = await sharp(buffer).resize(CANVAS_WIDTH, CANVAS_HEIGHT, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let transparentSlots = 0;
  for (const slot of layout.slots) {
    const cx = Math.max(4, Math.min(CANVAS_WIDTH - 5, Math.floor(slot.x + slot.width / 2)));
    const cy = Math.max(4, Math.min(CANVAS_HEIGHT - 5, Math.floor(slot.y + slot.height / 2)));
    let alphaSum = 0;
    for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) alphaSum += data[((cy + dy) * CANVAS_WIDTH + (cx + dx)) * 4 + 3];
    if (alphaSum / 81 < 250) transparentSlots += 1;
  }
  const totalSlots = layout.slots.length;
  const warning = transparentSlots === totalSlots ? null : `กรอบนี้ไม่มีช่องโปร่งใส รูปภาพอาจถูกกรอบบัง (พบความโปร่งใส ${transparentSlots}/${totalSlots} ช่อง)`;
  return { valid: true, width: meta.width, height: meta.height, hasAlpha: Boolean(meta.hasAlpha), transparentSlots, totalSlots, warning };
}

async function generateCalibrationSheet(outputPath) {
  if (!outputPath) throw new Error('generateCalibrationSheet requires outputPath');
  ensureDir(outputPath);
  const gridBoxes = LAYOUTS['4-grid'].slots
    .map((s, i) => `<rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" fill="none" stroke="#2563eb" stroke-width="2"/><text x="${s.x + 14}" y="${s.y + 30}" font-family="'Segoe UI','Helvetica Neue',Arial,sans-serif" font-size="18" fill="#2563eb">4-GRID #${i + 1} (${s.width}x${s.height})</text>`).join('');
  const stripBoxes = LAYOUTS['dual-strip'].slots
    .map((s) => `<rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" fill="none" stroke="#dc2626" stroke-width="1.5" stroke-dasharray="8 6"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" viewBox="0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}">
    <rect width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" fill="#ffffff"/>
    <rect x="1" y="1" width="${CANVAS_WIDTH - 2}" height="${CANVAS_HEIGHT - 2}" fill="none" stroke="#111111" stroke-width="2"/>
    <rect x="20" y="20" width="${CANVAS_WIDTH - 40}" height="${CANVAS_HEIGHT - 40}" fill="none" stroke="#555555" stroke-width="1" stroke-dasharray="6 4"/>
    <line x1="0" y1="0" x2="70" y2="70" stroke="#111111" stroke-width="2"/><line x1="${CANVAS_WIDTH}" y1="0" x2="${CANVAS_WIDTH - 70}" y2="70" stroke="#111111" stroke-width="2"/>
    <line x1="0" y1="${CANVAS_HEIGHT}" x2="70" y2="${CANVAS_HEIGHT - 70}" stroke="#111111" stroke-width="2"/><line x1="${CANVAS_WIDTH}" y1="${CANVAS_HEIGHT}" x2="${CANVAS_WIDTH - 70}" y2="${CANVAS_HEIGHT - 70}" stroke="#111111" stroke-width="2"/>
    <line x1="620" y1="0" x2="620" y2="${CANVAS_HEIGHT}" stroke="#dc2626" stroke-width="2" stroke-dasharray="14 8"/>
    ${gridBoxes}${stripBoxes}
    <text x="620" y="64" text-anchor="middle" font-family="'Segoe UI','Helvetica Neue',Arial,sans-serif" font-size="28" font-weight="bold" fill="#111111">BAAN KROB A6 CALIBRATION • 1240x1748 @ 300 DPI</text>
    <text x="620" y="1690" text-anchor="middle" font-family="'Segoe UI','Helvetica Neue',Arial,sans-serif" font-size="24" font-weight="bold" fill="#111111">105 x 148 mm</text>
  </svg>`;
  await sharp(Buffer.from(svg)).withMetadata({ density: DPI }).png().toFile(outputPath);
  return { width: CANVAS_WIDTH, height: CANVAS_HEIGHT, dpi: DPI, outputPath };
}

module.exports = {
  CANVAS_WIDTH, CANVAS_HEIGHT, DPI, LAYOUTS,
  configureMemoryProfile, applyFilter, buildDateStampSvg,
  compositeA6, generateGif, generateFramedLiveGif, encodeFramedLiveMp4,
  generateThumbnail, validateFramePng, generateCalibrationSheet
};