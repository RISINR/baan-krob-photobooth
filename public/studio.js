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
    { id: 'soft-glow', key: 'filterSoftGlow', css: 'brightness(1.09) contrast(0.94) saturate(1.06)' },
    { id: 'zine-bw', key: 'filterZineBw', css: 'grayscale(1) contrast(1.45) brightness(0.96)' },
    { id: 'vintage', key: 'filterVintage', css: 'sepia(0.32) contrast(1.06) brightness(1.03) saturate(0.82)' }
  ];

  const getLayoutDef = (id) => LAYOUT_DEFS[id] || LAYOUT_DEFS['4-grid'];
  const getSlots = (id) => getLayoutDef(id).slots;
  const getPhotoCount = (id) => getLayoutDef(id).photoCount;

  let bridge = null;
  let stepIndex = 0;
  let drawGen = 0;
  let canvasBound = false;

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

  function bindCanvasClick() {
    if (canvasBound || !bridge) return;
    const cv = bridge.$('studio-canvas');
    if (!cv) return;
    canvasBound = true;
    cv.addEventListener('click', (e) => {
      const step = STEPS[stepIndex];
      if (!step || step.id !== 'pick') return;
      const st = bridge.st;
      const rect = cv.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = ((e.clientX - rect.left) / rect.width) * 1240;
      const y = ((e.clientY - rect.top) / rect.height) * 1748;
      const slots = getSlots(st.layoutId);
      const hit = slots.find((sl) => x >= sl.x && x <= sl.x + sl.w && y >= sl.y && y <= sl.y + sl.h);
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
    const step = STEPS[stepIndex];
    const isPickStep = !step || step.id === 'pick';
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
    titleKey: 'studioStep2Title',
    getTimeoutSeconds: (ctx) => clampInt(ctx.st.cfg.studioDecorateSeconds, 15, 300, 60),
    onEnter(ctx) {
      ensureValidFrameForStep2(ctx.st);
    },
    render(ctx) {
      const { $, st, I18n, unlockAudio, tone, frameUrl, onComplete } = ctx;
      $('pick-section').classList.add('hidden');
      $('decorate-section').classList.remove('hidden');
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
      FILTERS.forEach((f, fIdx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn filter-btn' + (f.id === st.filterId ? ' selected' : '');
        b.setAttribute('aria-pressed', String(f.id === st.filterId));
        const swatch = document.createElement('span');
        swatch.className = 'filter-swatch';
        swatch.dataset.filter = f.id;
        swatch.setAttribute('aria-hidden', 'true');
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
      if (confirmBtn) {
        confirmBtn.disabled = !allSlotsFilled(st) || st.isSubmitting;
      }
    },
    onTimeout(ctx) {
      if (!allSlotsFilled(ctx.st)) autoFillEmptySlots(ctx);
      ensureValidFrameForStep2(ctx.st);
      ctx.onComplete();
    }
  };

  const STEPS = [Step1PickPhotos, Step2Decorate];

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
    STEPS.forEach((step, idx) => {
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
      if (idx < STEPS.length - 1) {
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
    bindCanvasClick();
    $('studio-copies-pill').textContent = copiesText(st.session && st.session.copies);
    $('studio-error').classList.add('hidden');
    renderStepper();
    const step = STEPS[stepIndex];
    if (step && typeof step.render === 'function') step.render(bridge);
    drawCanvas();
  }

  function startCurrentStepTimer() {
    if (!bridge) return;
    const step = STEPS[stepIndex];
    if (!step || typeof step.getTimeoutSeconds !== 'function') return;
    const secs = step.getTimeoutSeconds(bridge);
    updateTimerPill(secs);
    bridge.onStartStepTimer('studio', secs, (rem) => updateTimerPill(rem), () => handleTimeout());
  }

  function goToStep(idxOrId) {
    if (!bridge) return;
    const prevIdx = stepIndex;
    const targetIdx = typeof idxOrId === 'number'
      ? idxOrId
      : STEPS.findIndex((s) => s.id === idxOrId);
    if (targetIdx < 0 || targetIdx >= STEPS.length) return;
    stepIndex = targetIdx;
    const step = STEPS[stepIndex];
    if (step && typeof step.onEnter === 'function') step.onEnter(bridge);
    render();
    const panel = bridge.$(stepIndex === 0 ? 'pick-section' : 'decorate-section');
    if (panel && bridge.Sfx && prevIdx !== stepIndex) {
      bridge.Sfx.pulsePop(panel, stepIndex > prevIdx ? 'step-enter-next' : 'step-enter-back');
    }
    startCurrentStepTimer();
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
    st.isSubmitting = false;
    goToStep(0);
  }

  function handleTimeout() {
    if (!bridge) return;
    const step = STEPS[stepIndex];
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
    getSteps: () => STEPS.slice(),
    getStepIndex: () => stepIndex,
    getCurrentStep: () => STEPS[stepIndex] || null,
    init,
    enter,
    goToStep,
    render,
    drawCanvas,
    updateTimerPill,
    autoFillEmptySlots,
    allSlotsFilled
  };
})(window);
