(function (global) {
  'use strict';

  const LAYOUT_DEFS = {
    '1-poster': {
      id: '1-poster',
      photoCount: 1,
      labelKey: 'layout1Poster',
      slots: [{ s: 0, x: 90, y: 180, w: 1060, h: 1320 }]
    },
    '2-grid': {
      id: '2-grid',
      photoCount: 2,
      labelKey: 'layout2Grid',
      slots: [
        { s: 0, x: 90, y: 180, w: 1060, h: 640 },
        { s: 1, x: 90, y: 860, w: 1060, h: 640 }
      ]
    },
    '4-grid': {
      id: '4-grid',
      photoCount: 4,
      labelKey: 'layout4Grid',
      slots: [
        { s: 0, x: 60, y: 172, w: 542, h: 660 },
        { s: 1, x: 638, y: 172, w: 542, h: 660 },
        { s: 2, x: 60, y: 868, w: 542, h: 660 },
        { s: 3, x: 638, y: 868, w: 542, h: 660 }
      ]
    },
    'dual-strip': {
      id: 'dual-strip',
      photoCount: 4,
      labelKey: 'layoutDualStrip',
      cutLineX: 620,
      slots: [0, 1, 2, 3].flatMap((i) => [
        { s: i, x: 40, y: 96 + i * 368, w: 540, h: 344 },
        { s: i, x: 660, y: 96 + i * 368, w: 540, h: 344 }
      ])
    },
    '6-grid': {
      id: '6-grid',
      photoCount: 6,
      labelKey: 'layout6Grid',
      slots: [
        { s: 0, x: 60, y: 172, w: 542, h: 432 },
        { s: 1, x: 638, y: 172, w: 542, h: 432 },
        { s: 2, x: 60, y: 634, w: 542, h: 432 },
        { s: 3, x: 638, y: 634, w: 542, h: 432 },
        { s: 4, x: 60, y: 1096, w: 542, h: 432 },
        { s: 5, x: 638, y: 1096, w: 542, h: 432 }
      ]
    }
  };

  const LAYOUT_ORDER = ['1-poster', '2-grid', '4-grid', 'dual-strip', '6-grid'];
  const LAYOUT_SLOTS = Object.fromEntries(LAYOUT_ORDER.map((k) => [k, LAYOUT_DEFS[k].slots]));

  const FILTERS = [
    { id: 'natural', key: 'filterNatural', css: 'brightness(1.03) saturate(1.06)' },
    { id: 'soft-glow', key: 'filterSoftGlow', css: 'brightness(1.09) contrast(0.95) saturate(1.06)' },
    { id: 'zine-bw', key: 'filterZineBw', css: 'grayscale(1) brightness(1.03) contrast(1.45)' },
    { id: 'vintage', key: 'filterVintage', css: 'sepia(0.32) brightness(1.03) contrast(1.06) saturate(0.82)' }
  ];

  const STICKERS = [
    { id: 'heart', glyph: '♥', label: 'Heart', color: '#ff5d8f' },
    { id: 'sparkle', glyph: '✦', label: 'Spark', color: '#ffb703' },
    { id: 'star', glyph: '★', label: 'Star', color: '#ffd166' },
    { id: 'crown', glyph: '♛', label: 'Crown', color: '#f59e0b' },
    { id: 'bow', glyph: '⋈', label: 'Bow', color: '#fb7185' },
    { id: 'camera', glyph: '◉', label: 'Cam', color: '#38bdf8' },
    { id: 'cat', glyph: '🐱', label: 'Kitty', color: '#f97316' },
    { id: 'flower', glyph: '✿', label: 'Flower', color: '#f472b6' },
    { id: 'paw', glyph: '🐾', label: 'Paw', color: '#a78bfa' },
    { id: 'sun', glyph: '☀', label: 'Sun', color: '#facc15' },
    { id: 'note', glyph: '♪', label: 'Music', color: '#34d399' },
    { id: 'kiss', glyph: '❥', label: 'Love', color: '#e11d48' }
  ];
  const CAPTION_COLORS = ['#2c2420', '#ffffff', '#e11d48', '#2563eb', '#d97706', '#059669'];

  const getLayoutDef = (id) => LAYOUT_DEFS[id] || LAYOUT_DEFS['4-grid'];
  const getSlots = (id) => getLayoutDef(id).slots;
  const getPhotoCount = (id) => getLayoutDef(id).photoCount;

  let bridge = null;
  let stepIndex = 0;
  let drawGen = 0;
  let canvasBound = false;
  let dragStickerIdx = -1;
  let dragOffset = { x: 0, y: 0 };

  function getActiveSteps() {
    if (!bridge || !bridge.st) return STEPS.slice();
    return STEPS.filter((s) => (typeof s.isEnabled === 'function' ? s.isEnabled(bridge) : true));
  }

  function isStepEnabled(id) {
    return getActiveSteps().some((s) => s.id === id);
  }

  function clampInt(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  }

  function isSlotFilled(st, idx) {
    return idx != null && Number.isInteger(idx) && Boolean(st.shots[idx]);
  }

  function allSlotsFilled(st) {
    const count = getPhotoCount(st.layoutId);
    if (!Array.isArray(st.picked) || st.picked.length !== count) return false;
    return st.picked.every((idx) => isSlotFilled(st, idx));
  }

  function nextEmptySlot(st, afterIdx) {
    const count = st.picked.length;
    for (let offset = 1; offset <= count; offset += 1) {
      const idx = (afterIdx + offset) % count;
      if (!isSlotFilled(st, st.picked[idx])) return idx;
    }
    return (afterIdx + 1) % count;
  }

  function autoFillEmptySlots(ctx) {
    const st = ctx.st;
    const count = getPhotoCount(st.layoutId);
    if (!Array.isArray(st.picked) || st.picked.length !== count) {
      st.picked = Array(count).fill(null);
    }
    const used = new Set(st.picked.filter((v) => isSlotFilled(st, v)));
    let nextShot = 0;
    for (let s = 0; s < count; s += 1) {
      if (isSlotFilled(st, st.picked[s])) continue;
      while (nextShot < st.shots.length && used.has(nextShot)) nextShot += 1;
      if (nextShot < st.shots.length) {
        st.picked[s] = nextShot;
        used.add(nextShot);
      } else if (st.shots.length > 0) {
        st.picked[s] = s % st.shots.length;
      }
    }
    return st.picked;
  }

  function findBestFrameForLayout(st, layoutId, matchPhotoCountOnly) {
    const exact = st.frames.find((f) => f.layout === layoutId);
    if (exact) return exact;
    if (matchPhotoCountOnly) {
      const targetCount = getPhotoCount(layoutId);
      return st.frames.find((f) => getPhotoCount(f.layout) === targetCount) || null;
    }
    return null;
  }

  function ensureValidFrameForStep2(st) {
    const targetCount = getPhotoCount(st.layoutId);
    const cur = st.frames.find((f) => f.id === st.frameId);
    if (cur && getPhotoCount(cur.layout) === targetCount) {
      st.layoutId = cur.layout;
      return cur;
    }
    const best = findBestFrameForLayout(st, st.layoutId, true);
    st.frameId = best ? best.id : null;
    if (best) st.layoutId = best.layout;
    return best;
  }

  function drawStickerShape(ctx, item, scale, selected) {
    const def = STICKERS.find((s) => s.id === item.id) || STICKERS[0];
    const x = item.x * scale;
    const y = item.y * scale;
    const sz = Math.max(18, Math.round((item.size || 104) * scale));
    ctx.save();
    ctx.translate(x, y);
    ctx.font = `700 ${sz}px "Prompt", "IBM Plex Sans Thai", "Segoe UI Emoji", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(3, Math.round(sz * 0.14));
    ctx.strokeStyle = '#ffffff';
    ctx.strokeText(def.glyph, 0, 0);
    ctx.fillStyle = def.color;
    ctx.fillText(def.glyph, 0, 0);
    if (selected) {
      const box = sz * 0.65;
      ctx.strokeStyle = '#d95b3c';
      ctx.lineWidth = Math.max(1.5, 4 * scale);
      ctx.setLineDash([Math.max(4, 8 * scale), Math.max(3, 6 * scale)]);
      ctx.strokeRect(-box, -box, box * 2, box * 2);
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  function drawOverlayDecorations(ctx, st, scale, showSelection) {
    const stickers = Array.isArray(st.stickers) ? st.stickers : [];
    stickers.forEach((item, idx) => {
      drawStickerShape(ctx, item, scale, showSelection && st.selectedStickerIdx === idx);
    });
    const cap = String(st.caption || '').trim();
    if (cap) {
      const fs = Math.max(10, Math.round(32 * scale));
      const yPos = 1556 * scale;
      ctx.save();
      ctx.font = `700 ${fs}px "Prompt", "IBM Plex Sans Thai", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(3, 8 * scale);
      const textCol = st.captionColor || '#2c2420';
      ctx.strokeStyle = textCol.toLowerCase() === '#ffffff' ? '#2c2420' : '#ffffff';
      const drawAt = (cx) => {
        ctx.strokeText(cap, cx, yPos);
        ctx.fillStyle = textCol;
        ctx.fillText(cap, cx, yPos);
      };
      if (st.layoutId === 'dual-strip') {
        drawAt(310 * scale);
        drawAt(930 * scale);
      } else {
        drawAt(620 * scale);
      }
      ctx.restore();
    }
  }

  function bindCanvasClick() {
    if (canvasBound || !bridge) return;
    const cv = bridge.$('studio-canvas');
    if (!cv) return;
    canvasBound = true;
    const toCanvasCoords = (e) => {
      const rect = cv.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      return {
        x: ((e.clientX - rect.left) / rect.width) * 1240,
        y: ((e.clientY - rect.top) / rect.height) * 1748
      };
    };
    cv.addEventListener('pointerdown', (e) => {
      const activeSteps = getActiveSteps();
      const step = activeSteps[stepIndex];
      if (!step) return;
      const pt = toCanvasCoords(e);
      if (!pt) return;
      const st = bridge.st;
      if (step.id === 'stickers' && Array.isArray(st.stickers)) {
        let hitIdx = -1;
        for (let i = st.stickers.length - 1; i >= 0; i -= 1) {
          const s = st.stickers[i];
          const r = (s.size || 104) * 0.72;
          if (Math.abs(pt.x - s.x) <= r && Math.abs(pt.y - s.y) <= r) {
            hitIdx = i;
            break;
          }
        }
        st.selectedStickerIdx = hitIdx;
        if (hitIdx >= 0) {
          dragStickerIdx = hitIdx;
          dragOffset = { x: pt.x - st.stickers[hitIdx].x, y: pt.y - st.stickers[hitIdx].y };
          if (typeof cv.setPointerCapture === 'function') try { cv.setPointerCapture(e.pointerId); } catch (_e) {}
          bridge.unlockAudio();
        }
        render();
        return;
      }
      if (step.id !== 'pick') return;
      const slots = getSlots(st.layoutId);
      const hit = slots.find((sl) => pt.x >= sl.x && pt.x <= sl.x + sl.w && pt.y >= sl.y && pt.y <= sl.y + sl.h);
      if (!hit) return;
      bridge.unlockAudio();
      if (isSlotFilled(st, st.picked[hit.s]) && st.activeSlot === hit.s) {
        bridge.tone(460, 0.04, 'sine', 0.07);
        st.picked[hit.s] = null;
      } else {
        bridge.tone(540, 0.04, 'sine', 0.07);
        st.activeSlot = hit.s;
      }
      render();
    });
    cv.addEventListener('pointermove', (e) => {
      if (dragStickerIdx < 0) return;
      const st = bridge.st;
      const item = st.stickers && st.stickers[dragStickerIdx];
      if (!item) return;
      const pt = toCanvasCoords(e);
      if (!pt) return;
      item.x = Math.max(48, Math.min(1192, Math.round(pt.x - dragOffset.x)));
      item.y = Math.max(48, Math.min(1700, Math.round(pt.y - dragOffset.y)));
      drawCanvas();
    });
    const endDrag = () => { dragStickerIdx = -1; };
    cv.addEventListener('pointerup', endDrag);
    cv.addEventListener('pointercancel', endDrag);
  }

  function drawRoundedRectPath(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function createLayoutIconSvg(layoutId) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'layout-mini-svg');
    svg.setAttribute('viewBox', '0 0 20 26');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '21');
    svg.setAttribute('aria-hidden', 'true');

    const outer = document.createElementNS(NS, 'rect');
    outer.setAttribute('x', '1');
    outer.setAttribute('y', '1');
    outer.setAttribute('width', '18');
    outer.setAttribute('height', '24');
    outer.setAttribute('rx', '2');
    outer.setAttribute('fill', 'none');
    outer.setAttribute('stroke', 'currentColor');
    outer.setAttribute('stroke-width', '1.4');
    svg.appendChild(outer);

    const def = getLayoutDef(layoutId);
    def.slots.forEach((sl) => {
      const r = document.createElementNS(NS, 'rect');
      r.setAttribute('x', (1.8 + (sl.x / 1240) * 16.4).toFixed(2));
      r.setAttribute('y', (1.8 + (sl.y / 1748) * 22.4).toFixed(2));
      r.setAttribute('width', Math.max(2, (sl.w / 1240) * 16.4).toFixed(2));
      r.setAttribute('height', Math.max(2, (sl.h / 1748) * 22.4).toFixed(2));
      r.setAttribute('rx', '0.8');
      r.setAttribute('fill', 'currentColor');
      r.setAttribute('opacity', '0.78');
      svg.appendChild(r);
    });
    return svg;
  }

  function drawEmptyPlaceholder(ctx, slot, scale, isActive, labelText) {
    const dx = slot.x * scale, dy = slot.y * scale, dw = slot.w * scale, dh = slot.h * scale;
    ctx.save();
    drawRoundedRectPath(ctx, dx, dy, dw, dh, Math.max(4, 14 * scale));
    ctx.fillStyle = isActive ? '#fff8e6' : '#f4efe8';
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, (isActive ? 5 : 2.5) * scale);
    ctx.setLineDash([Math.max(4, 12 * scale), Math.max(3, 8 * scale)]);
    ctx.strokeStyle = isActive ? '#d95b3c' : '#c0b6aa';
    ctx.stroke();
    ctx.setLineDash([]);

    const cx = dx + dw / 2, cy = dy + dh / 2;
    const minDim = Math.min(dw, dh);
    const badgeR = Math.max(12, Math.min(24, minDim * 0.16));
    ctx.beginPath();
    ctx.arc(cx, cy - badgeR * 0.55, badgeR, 0, Math.PI * 2);
    ctx.fillStyle = isActive ? '#d95b3c' : '#2c2420';
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(badgeR * 1.05)}px Prompt, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(slot.s + 1), cx, cy - badgeR * 0.52);

    const plusSize = Math.max(8, Math.round(badgeR * 0.5));
    const py = cy + badgeR * 0.95;
    ctx.strokeStyle = isActive ? '#d95b3c' : '#786e64';
    ctx.lineWidth = Math.max(1.6, 4 * scale);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - plusSize, py);
    ctx.lineTo(cx + plusSize, py);
    ctx.moveTo(cx, py - plusSize);
    ctx.lineTo(cx, py + plusSize);
    ctx.stroke();

    if (dw > 95 && dh > 90 && labelText) {
      ctx.fillStyle = isActive ? '#a53d24' : '#786e64';
      ctx.font = `600 ${Math.max(8, Math.round(24 * scale))}px "IBM Plex Sans Thai", sans-serif`;
      ctx.fillText(labelText, cx, py + badgeR * 0.95);
    }

    if (isActive) {
      const tk = Math.max(6, Math.round(22 * scale));
      const pad = Math.max(3, Math.round(8 * scale));
      ctx.strokeStyle = '#d95b3c';
      ctx.lineWidth = Math.max(1.5, 4 * scale);
      ctx.beginPath();
      ctx.moveTo(dx + pad, dy + pad + tk); ctx.lineTo(dx + pad, dy + pad); ctx.lineTo(dx + pad + tk, dy + pad);
      ctx.moveTo(dx + dw - pad - tk, dy + pad); ctx.lineTo(dx + dw - pad, dy + pad); ctx.lineTo(dx + dw - pad, dy + pad + tk);
      ctx.moveTo(dx + pad, dy + dh - pad - tk); ctx.lineTo(dx + pad, dy + dh - pad); ctx.lineTo(dx + pad + tk, dy + dh - pad);
      ctx.moveTo(dx + dw - pad - tk, dy + dh - pad); ctx.lineTo(dx + dw - pad, dy + dh - pad); ctx.lineTo(dx + dw - pad, dy + dh - pad - tk);
      ctx.stroke();
    }
    ctx.restore();
  }

  async function drawCanvas() {
    if (!bridge) return;
    const { $, st, I18n, frameUrl, loadFrameImg, buildFilterCss } = bridge;
    const cv = $('studio-canvas');
    if (!cv) return;
    const myGen = ++drawGen;
    const ctx = cv.getContext('2d');
    const scale = cv.width / 1240;
    const layoutDef = getLayoutDef(st.layoutId);
    const slots = layoutDef.slots;
    const activeSteps = getActiveSteps();
    const step = activeSteps[stepIndex];
    const isPickStep = !step || step.id === 'pick';
    const isStickersStep = step && step.id === 'stickers';
    const fCss = buildFilterCss();

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cv.width, cv.height);

    if (isPickStep) {
      ctx.save();
      const m = 12 * scale;
      const tk = Math.max(8, 28 * scale);
      ctx.strokeStyle = '#e5ded4';
      ctx.lineWidth = Math.max(1, 3 * scale);
      ctx.strokeRect(m, m, cv.width - m * 2, cv.height - m * 2);
      ctx.strokeStyle = '#a89f94';
      ctx.lineWidth = Math.max(1.2, 3.5 * scale);
      ctx.beginPath();
      ctx.moveTo(m, m + tk); ctx.lineTo(m, m); ctx.lineTo(m + tk, m);
      ctx.moveTo(cv.width - m - tk, m); ctx.lineTo(cv.width - m, m); ctx.lineTo(cv.width - m, m + tk);
      ctx.moveTo(m, cv.height - m - tk); ctx.lineTo(m, cv.height - m); ctx.lineTo(m + tk, cv.height - m);
      ctx.moveTo(cv.width - m - tk, cv.height - m); ctx.lineTo(cv.width - m, cv.height - m); ctx.lineTo(cv.width - m, cv.height - m - tk);
      ctx.stroke();
      if (layoutDef.cutLineX) {
        ctx.setLineDash([Math.max(4, 12 * scale), Math.max(3, 10 * scale)]);
        ctx.strokeStyle = '#d4cbc0';
        ctx.beginPath();
        ctx.moveTo(layoutDef.cutLineX * scale, 24 * scale);
        ctx.lineTo(layoutDef.cutLineX * scale, cv.height - 24 * scale);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }

    slots.forEach((slot) => {
      const idx = st.picked[slot.s];
      const shot = isSlotFilled(st, idx) ? st.shots[idx] : null;
      const dx = slot.x * scale, dy = slot.y * scale, dw = slot.w * scale, dh = slot.h * scale;
      if (!shot || !shot.img) {
        drawEmptyPlaceholder(ctx, slot, scale, isPickStep && st.activeSlot === slot.s, I18n.t('emptySlotCanvasText'));
        return;
      }
      const iw = shot.img.naturalWidth || shot.img.width;
      const ih = shot.img.naturalHeight || shot.img.height;
      const rS = iw / ih, rD = dw / dh;
      let sx = 0, sy = 0, sw = iw, sh = ih;
      if (rS > rD) { sw = ih * rD; sx = (iw - sw) / 2; }
      else { sh = iw / rD; sy = (ih - sh) / 2; }
      ctx.save();
      ctx.filter = fCss;
      ctx.drawImage(shot.img, sx, sy, sw, sh, dx, dy, dw, dh);
      ctx.restore();

      if (isPickStep) {
        ctx.save();
        const active = st.activeSlot === slot.s;
        ctx.strokeStyle = active ? '#d95b3c' : 'rgba(44, 36, 32, 0.25)';
        ctx.lineWidth = Math.max(1.5, (active ? 6 : 2) * scale);
        ctx.strokeRect(dx, dy, dw, dh);
        const br = Math.max(9, Math.round(24 * scale));
        ctx.fillStyle = active ? '#d95b3c' : 'rgba(20, 16, 14, 0.78)';
        drawRoundedRectPath(ctx, dx + 8 * scale, dy + 8 * scale, br * 1.45, br * 1.45, 5 * scale);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${Math.round(br * 0.85)}px Prompt, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(slot.s + 1), dx + 8 * scale + br * 0.72, dy + 8 * scale + br * 0.74);
        ctx.restore();
      }
    });

    if (!isPickStep) {
      const frame = st.frames.find((f) => f.id === st.frameId) || null;
      if (frame) {
        const fi = await loadFrameImg(frameUrl(frame));
        if (myGen !== drawGen) return;
        if (fi) ctx.drawImage(fi, 0, 0, cv.width, cv.height);
      }
      if (st.cfg.featureStudioStickers !== false) {
        drawOverlayDecorations(ctx, st, scale, isStickersStep);
      }
      if (st.cfg.stampDate !== false) {
        const now = new Date();
        const label = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
        ctx.save();
        ctx.globalAlpha = 0.82;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#ffffff';
        ctx.fillStyle = '#2c2420';
        if (st.layoutId === 'dual-strip') {
          const fs = Math.max(7, Math.round(16 * scale));
          ctx.font = `bold ${fs}px Consolas, "Courier New", monospace`;
          ctx.textAlign = 'center';
          ctx.lineWidth = Math.max(1.2, 3 * scale);
          [310, 930].forEach((x) => {
            ctx.strokeText(label, x * scale, 1714 * scale);
            ctx.fillText(label, x * scale, 1714 * scale);
          });
        } else {
          const fs = Math.max(8, Math.round(19 * scale));
          ctx.font = `bold ${fs}px Consolas, "Courier New", monospace`;
          ctx.textAlign = 'right';
          ctx.lineWidth = Math.max(1.5, 3.5 * scale);
          ctx.strokeText(label, 1140 * scale, 1703 * scale);
          ctx.fillText(label, 1140 * scale, 1703 * scale);
        }
        ctx.restore();
      }
    }

    if (step && typeof step.onAfterDraw === 'function') {
      step.onAfterDraw(bridge, ctx, cv, scale);
    }
  }

  const Step1PickPhotos = {
    id: 'pick',
    panelId: 'pick-section',
    titleKey: 'studioStep1Title',
    getTimeoutSeconds: (ctx) => clampInt(ctx.st.cfg.studioPickSeconds, 15, 300, 60),
    onEnter(ctx) {
      const st = ctx.st;
      const count = getPhotoCount(st.layoutId);
      if (!Array.isArray(st.picked) || st.picked.length !== count) {
        st.picked = Array(count).fill(null);
      }
      if (st.activeSlot == null || st.activeSlot >= count) st.activeSlot = 0;
    },
    render(ctx) {
      const { $, st, I18n, unlockAudio, tone } = ctx;
      const count = getPhotoCount(st.layoutId);
      $('pick-section').classList.remove('hidden');
      $('decorate-section').classList.add('hidden');
      if ($('stickers-section')) $('stickers-section').classList.add('hidden');
      $('studio-hint').textContent = I18n.t('pickStepHint', { n: count });

      const lpr = $('layout-picker-row');
      lpr.replaceChildren();
      LAYOUT_ORDER.forEach((lid) => {
        if (lid === '6-grid' && st.shots.length < 6) return;
        const def = LAYOUT_DEFS[lid];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn layout-pill' + (st.layoutId === lid ? ' selected' : '');
        btn.setAttribute('aria-pressed', String(st.layoutId === lid));
        const lbl = document.createElement('span');
        lbl.textContent = I18n.t(def.labelKey);
        btn.replaceChildren(createLayoutIconSvg(lid), lbl);
        btn.onclick = () => {
          if (st.layoutId === lid) return;
          unlockAudio();
          if (ctx.Sfx) { ctx.Sfx.playTap(); ctx.Sfx.pulsePop($('studio-canvas')); }
          else tone(560, 0.04, 'sine', 0.08);
          st.layoutId = lid;
          st.picked = Array(def.photoCount).fill(null);
          st.activeSlot = 0;
          const match = findBestFrameForLayout(st, lid, false);
          st.frameId = match ? match.id : null;
          render();
        };
        lpr.appendChild(btn);
      });

      const sb = $('slot-bar');
      sb.replaceChildren();
      sb.dataset.count = String(count);
      let filledCount = 0;
      for (let sIdx = 0; sIdx < count; sIdx += 1) {
        const shotIdx = st.picked[sIdx];
        const filled = isSlotFilled(st, shotIdx);
        if (filled) filledCount += 1;
        const sBtn = document.createElement('button');
        sBtn.type = 'button';
        sBtn.className = 'btn slot-pill' + (st.activeSlot === sIdx ? ' active' : '') + (filled ? ' filled' : '');
        sBtn.setAttribute('aria-pressed', String(st.activeSlot === sIdx));
        const dot = document.createElement('span');
        dot.className = 'slot-dot';
        dot.setAttribute('aria-hidden', 'true');
        const txt = document.createElement('span');
        txt.textContent = filled
          ? I18n.t('slotFilledHint', { n: sIdx + 1, shot: shotIdx + 1 })
          : I18n.t('slotEmptyHint', { n: sIdx + 1 });
        sBtn.replaceChildren(dot, txt);
        sBtn.onclick = () => {
          unlockAudio();
          if (filled && st.activeSlot === sIdx) {
            if (ctx.Sfx) ctx.Sfx.playUnpop(); else tone(460, 0.04, 'sine', 0.07);
            st.picked[sIdx] = null;
          } else {
            if (ctx.Sfx) ctx.Sfx.playTap(); else tone(540, 0.04, 'sine', 0.07);
            st.activeSlot = sIdx;
          }
          if (ctx.Sfx) ctx.Sfx.pulsePop($('studio-canvas'));
          render();
        };
        sb.appendChild(sBtn);
      }

      const pg = $('pick-grid');
      pg.replaceChildren();
      const canSingleRetake = st.cfg.featureSingleRetake !== false && st.cfg.allowRetake !== false && !st.retakeUsed && typeof ctx.onRetakeSingleShot === 'function';
      st.shots.forEach((s, idx) => {
        const pos = st.picked.indexOf(idx);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pick-item' + (pos >= 0 ? ' picked' : '');
        btn.setAttribute('aria-label', 'Shot ' + (idx + 1));
        btn.setAttribute('aria-pressed', String(pos >= 0));
        const img = document.createElement('img');
        img.alt = '';
        img.src = s.url;
        const num = document.createElement('span');
        num.className = 'shot-num';
        num.textContent = String(idx + 1);
        const nodes = [img, num];
        if (pos >= 0) {
          const badge = document.createElement('span');
          badge.className = 'pick-badge';
          badge.textContent = String(pos + 1);
          nodes.push(badge);
        }
        if (canSingleRetake) {
          const rt = document.createElement('span');
          rt.className = 'pick-retake-chip';
          rt.setAttribute('role', 'button');
          rt.setAttribute('title', I18n.t('retakeShotTitle', { n: idx + 1 }));
          rt.textContent = '↻';
          rt.onclick = (ev) => {
            ev.stopPropagation();
            unlockAudio();
            if (ctx.Sfx) ctx.Sfx.playUnpop();
            ctx.onRetakeSingleShot(idx);
          };
          nodes.push(rt);
        }
        btn.replaceChildren(...nodes);
        btn.onclick = () => {
          unlockAudio();
          const wasReady = allSlotsFilled(st);
          const cur = st.picked.indexOf(idx);
          if (cur >= 0) {
            if (ctx.Sfx) ctx.Sfx.playUnpop(); else tone(460, 0.04, 'sine', 0.07);
            st.picked[cur] = null;
            st.activeSlot = cur;
          } else {
            const filledBefore = st.picked.filter((v) => isSlotFilled(st, v)).length;
            st.picked[st.activeSlot] = idx;
            st.activeSlot = nextEmptySlot(st, st.activeSlot);
            const nowReady = allSlotsFilled(st);
            if (ctx.Sfx) {
              if (!wasReady && nowReady) ctx.Sfx.playSparkle();
              else ctx.Sfx.playPop(filledBefore);
              ctx.Sfx.spawnBurst(btn, { glyphs: ['✦', '♥'], count: 6, spread: 56 });
            } else {
              tone(620, 0.04, 'sine', 0.08);
            }
          }
          if (ctx.Sfx) {
            ctx.Sfx.pulsePop($('studio-canvas'));
            if (!wasReady && allSlotsFilled(st)) ctx.Sfx.pulsePop($('btn-step-next'), 'fx-wiggle');
          }
          render();
        };
        pg.appendChild(btn);
      });

      const autoBtn = $('btn-auto-fill');
      const ready = allSlotsFilled(st);
      if (autoBtn) {
        autoBtn.disabled = ready || !st.shots.length;
        autoBtn.onclick = () => {
          unlockAudio();
          if (ctx.Sfx) {
            ctx.Sfx.playSparkle();
            ctx.Sfx.spawnBurst(autoBtn, { glyphs: ['✦', '★'], count: 7 });
            ctx.Sfx.pulsePop($('studio-canvas'));
          } else {
            tone(640, 0.05, 'sine', 0.09);
          }
          autoFillEmptySlots(ctx);
          render();
        };
      }

      const clearBtn = $('btn-clear-slots');
      if (clearBtn) {
        const anyFilled = st.picked.some((v) => isSlotFilled(st, v));
        clearBtn.disabled = !anyFilled;
        clearBtn.onclick = () => {
          unlockAudio();
          if (ctx.Sfx) { ctx.Sfx.playUnpop(); ctx.Sfx.pulsePop($('studio-canvas')); }
          else tone(440, 0.04, 'sine', 0.07);
          st.picked = Array(count).fill(null);
          st.activeSlot = 0;
          render();
        };
      }

      const retakeShotBtn = $('btn-retake-shot');
      if (retakeShotBtn) {
        retakeShotBtn.classList.toggle('hidden', !canSingleRetake);
        retakeShotBtn.onclick = () => {
          if (!canSingleRetake) return;
          unlockAudio();
          if (ctx.Sfx) ctx.Sfx.playUnpop();
          const curShotIdx = isSlotFilled(st, st.picked[st.activeSlot]) ? st.picked[st.activeSlot] : 0;
          ctx.onRetakeSingleShot(curShotIdx);
        };
      }

      const retakeBtn = $('btn-retake');
      if (retakeBtn) {
        retakeBtn.classList.toggle('hidden', !(st.captureMode === '4-direct' && st.cfg.allowRetake !== false && !st.retakeUsed));
      }

      const nextBtn = $('btn-step-next');
      if (nextBtn) {
        nextBtn.disabled = !ready;
        nextBtn.onclick = () => {
          if (!allSlotsFilled(st)) return;
          unlockAudio();
          if (ctx.Sfx) ctx.Sfx.playStepForward(); else tone(700, 0.05, 'triangle', 0.1);
          goToStep('decorate');
        };
      }
    },
    onTimeout(ctx) {
      autoFillEmptySlots(ctx);
      goToStep('decorate');
    }
  };

  const Step2Decorate = {
    id: 'decorate',
    panelId: 'decorate-section',
    titleKey: 'studioStep2Title',
    getTimeoutSeconds: (ctx) => clampInt(ctx.st.cfg.studioDecorateSeconds, 15, 300, 60),
    onEnter(ctx) {
      ensureValidFrameForStep2(ctx.st);
    },
    render(ctx) {
      const { $, st, I18n, unlockAudio, tone, frameUrl, onComplete } = ctx;
      $('pick-section').classList.add('hidden');
      $('decorate-section').classList.remove('hidden');
      if ($('stickers-section')) $('stickers-section').classList.add('hidden');
      $('studio-hint').textContent = I18n.t('decorateStepHint');

      const curCount = getPhotoCount(st.layoutId);
      const matchingFrames = st.frames.filter((f) => getPhotoCount(f.layout) === curCount);
      if (matchingFrames.length && !matchingFrames.some((f) => f.id === st.frameId)) {
        const preferred = matchingFrames.find((f) => f.layout === st.layoutId) || matchingFrames[0];
        st.frameId = preferred.id;
        st.layoutId = preferred.layout;
      }

      const fpr = $('frame-picker-row');
      fpr.replaceChildren();
      if (!matchingFrames.length) {
        const empty = document.createElement('span');
        empty.className = 'bar-sub';
        empty.textContent = I18n.t('noFrames');
        fpr.appendChild(empty);
      }
      matchingFrames.forEach((f) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fp-card' + (f.id === st.frameId ? ' selected' : '');
        btn.setAttribute('aria-pressed', String(f.id === st.frameId));
        const check = document.createElement('span');
        check.className = 'fp-check';
        check.setAttribute('aria-hidden', 'true');
        check.textContent = '✓';
        const thumb = document.createElement('div');
        thumb.className = 'fp-thumb';
        const img = document.createElement('img');
        img.alt = '';
        img.src = frameUrl(f);
        thumb.appendChild(img);
        const name = document.createElement('span');
        name.className = 'fp-name';
        name.textContent = f.name || 'Frame';
        btn.replaceChildren(check, thumb, name);
        btn.onclick = () => {
          unlockAudio();
          if (ctx.Sfx) {
            ctx.Sfx.playSparkle();
            ctx.Sfx.spawnBurst(btn, { glyphs: ['✦', '♥'], count: 6, spread: 54 });
            ctx.Sfx.pulsePop($('studio-canvas'));
          } else {
            tone(560, 0.04, 'sine', 0.08);
          }
          st.frameId = f.id;
          if (f.layout && getPhotoCount(f.layout) === curCount) {
            st.layoutId = f.layout;
          }
          render();
        };
        fpr.appendChild(btn);
      });

      const fr = $('filter-row');
      fr.replaceChildren();
      const thumbShot = Array.isArray(st.shots) && st.shots[0] ? st.shots[0] : null;
      FILTERS.forEach((f, fIdx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn filter-btn' + (f.id === st.filterId ? ' selected' : '');
        b.setAttribute('aria-pressed', String(f.id === st.filterId));
        const swatch = document.createElement('span');
        swatch.className = 'filter-swatch';
        swatch.dataset.filter = f.id;
        swatch.setAttribute('aria-hidden', 'true');
        if (thumbShot && thumbShot.url) {
          const thumbImg = document.createElement('img');
          thumbImg.className = 'filter-swatch-img';
          thumbImg.alt = '';
          thumbImg.src = thumbShot.url;
          thumbImg.style.filter = ctx.buildFilterCss(f.id, st.cfg);
          swatch.appendChild(thumbImg);
        }
        const lbl = document.createElement('span');
        lbl.textContent = I18n.t(f.key);
        b.replaceChildren(swatch, lbl);
        b.onclick = () => {
          unlockAudio();
          if (ctx.Sfx) {
            ctx.Sfx.playPop(fIdx);
            ctx.Sfx.pulsePop($('studio-canvas'));
          } else {
            tone(600, 0.04, 'sine', 0.08);
          }
          st.filterId = f.id;
          render();
        };
        fr.appendChild(b);
      });

      const backBtn = $('btn-step-back');
      if (backBtn) {
        backBtn.onclick = () => {
          unlockAudio();
          if (ctx.Sfx) ctx.Sfx.playStepBack(); else tone(480, 0.04, 'sine', 0.07);
          goToStep('pick');
        };
      }

      const confirmBtn = $('btn-confirm-complete');
      const hasStep3 = isStepEnabled('stickers');
      if (confirmBtn) {
        confirmBtn.disabled = !allSlotsFilled(st) || st.isSubmitting;
        confirmBtn.textContent = I18n.t(hasStep3 ? 'nextToStickersBtn' : 'confirmPrint');
        confirmBtn.onclick = () => {
          if (st.isSubmitting || !allSlotsFilled(st)) return;
          unlockAudio();
          if (ctx.Sfx) ctx.Sfx.playStepForward();
          if (hasStep3) goToStep('stickers');
          else onComplete();
        };
      }
    },
    onTimeout(ctx) {
      if (!allSlotsFilled(ctx.st)) autoFillEmptySlots(ctx);
      ensureValidFrameForStep2(ctx.st);
      if (isStepEnabled('stickers')) goToStep('stickers');
      else ctx.onComplete();
    }
  };

  const Step3Stickers = {
    id: 'stickers',
    panelId: 'stickers-section',
    titleKey: 'studioStep3Title',
    isEnabled: (ctx) => ctx.st.cfg.featureStudioStickers !== false,
    getTimeoutSeconds: (ctx) => clampInt(ctx.st.cfg.studioDecorateSeconds, 15, 300, 60),
    onEnter(ctx) {
      if (!Array.isArray(ctx.st.stickers)) ctx.st.stickers = [];
      if (ctx.st.selectedStickerIdx == null) ctx.st.selectedStickerIdx = -1;
      if (!ctx.st.captionColor) ctx.st.captionColor = CAPTION_COLORS[0];
    },
    render(ctx) {
      const { $, st, I18n, unlockAudio, onComplete } = ctx;
      $('pick-section').classList.add('hidden');
      $('decorate-section').classList.add('hidden');
      if ($('stickers-section')) $('stickers-section').classList.remove('hidden');
      $('studio-hint').textContent = I18n.t('stickersHint');

      const pal = $('sticker-palette');
      if (pal) {
        pal.replaceChildren();
        STICKERS.forEach((stk, idx) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn sticker-btn';
          const icon = document.createElement('span');
          icon.textContent = stk.glyph;
          icon.style.color = stk.color;
          const lbl = document.createElement('span');
          lbl.className = 'sticker-btn-lbl';
          lbl.textContent = stk.label;
          b.replaceChildren(icon, lbl);
          b.onclick = () => {
            unlockAudio();
            if (!Array.isArray(st.stickers)) st.stickers = [];
            if (st.stickers.length >= 8) st.stickers.shift();
            const offset = (st.stickers.length % 4) * 52 - 78;
            st.stickers.push({ id: stk.id, x: 620 + offset, y: 840 + ((idx % 3) - 1) * 70, size: 112 });
            st.selectedStickerIdx = st.stickers.length - 1;
            if (ctx.Sfx) { ctx.Sfx.playPop(st.stickers.length); ctx.Sfx.spawnBurst(b, { glyphs: [stk.glyph, '✦'], count: 5 }); }
            render();
          };
          pal.appendChild(b);
        });
      }

      const selValid = Array.isArray(st.stickers) && st.selectedStickerIdx >= 0 && st.selectedStickerIdx < st.stickers.length;
      const smallBtn = $('btn-sticker-smaller');
      const largeBtn = $('btn-sticker-larger');
      const delBtn = $('btn-sticker-del');
      const clearBtn = $('btn-stickers-clear');
      if (smallBtn) {
        smallBtn.classList.toggle('hidden', !selValid);
        smallBtn.onclick = () => {
          if (!selValid) return;
          st.stickers[st.selectedStickerIdx].size = Math.max(56, (st.stickers[st.selectedStickerIdx].size || 112) - 18);
          render();
        };
      }
      if (largeBtn) {
        largeBtn.classList.toggle('hidden', !selValid);
        largeBtn.onclick = () => {
          if (!selValid) return;
          st.stickers[st.selectedStickerIdx].size = Math.min(220, (st.stickers[st.selectedStickerIdx].size || 112) + 18);
          render();
        };
      }
      if (delBtn) {
        delBtn.classList.toggle('hidden', !selValid);
        delBtn.onclick = () => {
          if (!selValid) return;
          st.stickers.splice(st.selectedStickerIdx, 1);
          st.selectedStickerIdx = -1;
          if (ctx.Sfx) ctx.Sfx.playUnpop();
          render();
        };
      }
      if (clearBtn) {
        clearBtn.disabled = !(Array.isArray(st.stickers) && st.stickers.length) && !String(st.caption || '').trim();
        clearBtn.onclick = () => {
          st.stickers = [];
          st.selectedStickerIdx = -1;
          st.caption = '';
          if ($('studio-caption-inp')) $('studio-caption-inp').value = '';
          if (ctx.Sfx) ctx.Sfx.playUnpop();
          render();
        };
      }

      const capInp = $('studio-caption-inp');
      if (capInp) {
        if (capInp.value !== (st.caption || '')) capInp.value = st.caption || '';
        capInp.oninput = () => {
          st.caption = capInp.value.slice(0, 32);
          drawCanvas();
        };
      }

      const colBox = $('caption-colors');
      if (colBox) {
        colBox.replaceChildren();
        CAPTION_COLORS.forEach((hex) => {
          const dot = document.createElement('button');
          dot.type = 'button';
          dot.className = 'caption-color-dot' + ((st.captionColor || CAPTION_COLORS[0]) === hex ? ' selected' : '');
          dot.style.background = hex;
          dot.setAttribute('aria-label', hex);
          dot.onclick = () => {
            unlockAudio();
            st.captionColor = hex;
            render();
          };
          colBox.appendChild(dot);
        });
      }

      const backBtn = $('btn-stickers-back');
      if (backBtn) {
        backBtn.onclick = () => {
          unlockAudio();
          if (ctx.Sfx) ctx.Sfx.playStepBack();
          goToStep('decorate');
        };
      }
      const finishBtn = $('btn-confirm-stickers');
      if (finishBtn) {
        finishBtn.disabled = !allSlotsFilled(st) || st.isSubmitting;
        finishBtn.textContent = I18n.t('confirmPrint');
        finishBtn.onclick = () => {
          if (st.isSubmitting || !allSlotsFilled(st)) return;
          unlockAudio();
          if (ctx.Sfx) ctx.Sfx.playStepForward();
          onComplete();
        };
      }
    },
    onTimeout(ctx) {
      if (!allSlotsFilled(ctx.st)) autoFillEmptySlots(ctx);
      ensureValidFrameForStep2(ctx.st);
      ctx.onComplete();
    }
  };

  const STEPS = [Step1PickPhotos, Step2Decorate, Step3Stickers];

  function registerStep(stepDef) {
    if (!stepDef || !stepDef.id) throw new Error('registerStep requires stepDef.id');
    const idx = STEPS.findIndex((s) => s.id === stepDef.id);
    if (idx >= 0) STEPS[idx] = stepDef;
    else STEPS.push(stepDef);
  }

  function renderStepper() {
    if (!bridge) return;
    const { $, I18n } = bridge;
    const bar = $('studio-stepper');
    if (!bar) return;
    bar.replaceChildren();
    const activeSteps = getActiveSteps();
    activeSteps.forEach((step, idx) => {
      const isActive = idx === stepIndex;
      const isDone = idx < stepIndex;
      const item = document.createElement('div');
      item.className = 'stepper-item' + (isActive ? ' active' : '') + (isDone ? ' done' : '');
      if (isActive) item.setAttribute('aria-current', 'step');
      const num = document.createElement('span');
      num.className = 'stepper-num';
      num.setAttribute('aria-hidden', 'true');
      num.textContent = isDone ? '✓' : String(idx + 1).padStart(2, '0');
      const lbl = document.createElement('span');
      lbl.textContent = I18n.t(step.titleKey).replace(/^\d+\.\s*/, '');
      item.replaceChildren(num, lbl);
      bar.appendChild(item);
      if (idx < activeSteps.length - 1) {
        const arrow = document.createElement('span');
        arrow.className = 'stepper-arrow';
        arrow.setAttribute('aria-hidden', 'true');
        arrow.textContent = '→';
        bar.appendChild(arrow);
      }
    });
  }

  function updateTimerPill(sec) {
    if (!bridge) return;
    const { $, I18n } = bridge;
    const pill = $('studio-timer-pill');
    if (!pill) return;
    const s = Math.max(0, Math.round(Number(sec) || 0));
    pill.textContent = I18n.t('studioTimerPill', { s });
    pill.classList.toggle('warn-pulse', s <= 10);
  }

  function render() {
    if (!bridge) return;
    const { $, st, copiesText } = bridge;
    const activeSteps = getActiveSteps();
    if (stepIndex >= activeSteps.length) stepIndex = Math.max(0, activeSteps.length - 1);
    bindCanvasClick();
    $('studio-copies-pill').textContent = copiesText(st.session && st.session.copies);
    $('studio-error').classList.add('hidden');
    renderStepper();
    const step = activeSteps[stepIndex];
    if (step && typeof step.render === 'function') step.render(bridge);
    drawCanvas();
  }

  function startCurrentStepTimer() {
    if (!bridge) return;
    const activeSteps = getActiveSteps();
    const step = activeSteps[stepIndex];
    if (!step || typeof step.getTimeoutSeconds !== 'function') return;
    const secs = step.getTimeoutSeconds(bridge);
    updateTimerPill(secs);
    bridge.onStartStepTimer('studio', secs, (rem) => updateTimerPill(rem), () => handleTimeout());
  }

  function goToStep(idxOrId) {
    if (!bridge) return;
    const prevIdx = stepIndex;
    const activeSteps = getActiveSteps();
    const targetIdx = typeof idxOrId === 'number'
      ? idxOrId
      : activeSteps.findIndex((s) => s.id === idxOrId);
    if (targetIdx < 0 || targetIdx >= activeSteps.length) return;
    stepIndex = targetIdx;
    const step = activeSteps[stepIndex];
    if (step && typeof step.onEnter === 'function') step.onEnter(bridge);
    render();
    const panel = step && step.panelId ? bridge.$(step.panelId) : bridge.$('pick-section');
    if (panel && bridge.Sfx && prevIdx !== stepIndex) {
      bridge.Sfx.pulsePop(panel, stepIndex > prevIdx ? 'step-enter-next' : 'step-enter-back');
    }
    startCurrentStepTimer();
  }

  function exportOverlayBlob() {
    if (!bridge || !bridge.st) return Promise.resolve(null);
    const st = bridge.st;
    if (st.cfg.featureStudioStickers === false) return Promise.resolve(null);
    const hasStickers = Array.isArray(st.stickers) && st.stickers.length > 0;
    const hasCaption = Boolean(String(st.caption || '').trim());
    if (!hasStickers && !hasCaption) return Promise.resolve(null);
    return new Promise((resolve) => {
      const cv = document.createElement('canvas');
      cv.width = 1240;
      cv.height = 1748;
      const ctx = cv.getContext('2d');
      if (!ctx) { cv.width = cv.height = 0; return resolve(null); }
      drawOverlayDecorations(ctx, st, 1, false);
      cv.toBlob((blob) => {
        cv.width = 0;
        cv.height = 0;
        resolve(blob || null);
      }, 'image/png');
    });
  }

  function enter() {
    if (!bridge) return;
    const st = bridge.st;
    let initLayout = '4-grid';
    let def = findBestFrameForLayout(st, initLayout, false);
    if (!def && st.frames.length) {
      const alt = st.frames.find((f) => getPhotoCount(f.layout) <= st.shots.length);
      if (alt) {
        initLayout = alt.layout;
        def = alt;
      }
    }
    st.layoutId = initLayout;
    st.frameId = def ? def.id : null;
    st.picked = Array(getPhotoCount(st.layoutId)).fill(null);
    st.activeSlot = 0;
    st.stickers = [];
    st.selectedStickerIdx = -1;
    st.caption = '';
    st.isSubmitting = false;
    goToStep(0);
  }

  function handleTimeout() {
    if (!bridge) return;
    const activeSteps = getActiveSteps();
    const step = activeSteps[stepIndex];
    if (step && typeof step.onTimeout === 'function') step.onTimeout(bridge);
  }

  function init(ctx) {
    bridge = ctx;
    bindCanvasClick();
  }

  global.BoothStudio = {
    LAYOUTS: LAYOUT_DEFS,
    LAYOUT_ORDER,
    LAYOUT_SLOTS,
    FILTERS,
    STEPS,
    getLayout: getLayoutDef,
    getSlots,
    getPhotoCount,
    registerStep,
    getSteps: () => getActiveSteps(),
    getStepIndex: () => stepIndex,
    getCurrentStep: () => getActiveSteps()[stepIndex] || null,
    init,
    enter,
    goToStep,
    render,
    drawCanvas,
    exportOverlayBlob,
    updateTimerPill,
    autoFillEmptySlots,
    allSlotsFilled
  };
})(window);
