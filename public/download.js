(function () {
  'use strict';
  const I18n = window.BoothI18n;
  const Sfx = window.BoothSfx;
  const $ = (id) => document.getElementById(id);
  let currentSession = null;

  function parseFlagSvg(svgStr) {
    if (!svgStr) return null;
    try {
      const doc = new DOMParser().parseFromString(String(svgStr), 'image/svg+xml');
      const el = doc && doc.documentElement;
      return el && el.nodeName.toLowerCase() === 'svg' ? document.importNode(el, true) : null;
    } catch (_e) { return null; }
  }
  function showNotFoundError() {
    $('dl-loading').classList.add('hidden');
    $('dl-error').classList.remove('hidden');
  }
  function applyLang() {
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = I18n.t(el.getAttribute('data-i18n')); });
    const info = I18n.getLangInfo();
    const flagSvg = parseFlagSvg(I18n.FLAGS[info.code]);
    $('dl-lang-flag').replaceChildren(...(flagSvg ? [flagSvg] : []));
    $('dl-lang-code').textContent = info.short;
    document.querySelectorAll('#dl-lang-grid .btn').forEach((b) => {
      const active = b.dataset.lang === info.code;
      b.classList.toggle('selected', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
      const chk = b.querySelector('.dl-lang-check');
      if (chk) chk.textContent = active ? '✓' : '';
    });
    if (currentSession) {
      $('dl-time').textContent = currentSession.createdAt ? new Date(currentSession.createdAt).toLocaleString(info.locale || 'th-TH') : '';
      renderRawLinks(currentSession);
    }
  }
  function formatRawTitle(rawCount) {
    const lang = I18n.getLang ? I18n.getLang() : 'th';
    if (lang === 'en') return rawCount === 1 ? 'Original Shot (1)' : 'All ' + rawCount + ' Original Shots';
    if (lang === 'zh') return '全部 ' + rawCount + ' 张原图';
    if (lang === 'lo') return 'ຮູບຕົ້ນສະບັບທັງ ' + rawCount + ' ຊ໋ອດ';
    return 'ภาพต้นฉบับทั้ง ' + rawCount + ' ช็อต';
  }
  function renderRawLinks(s) {
    const grid = $('dl-raw-grid'), id = encodeURIComponent(s.id), urls = Array.isArray(s.rawUrls) ? s.rawUrls : [];
    const rawCount = Math.max(1, Math.min(6, urls.length || (Array.isArray(s.rawFilenames) && s.rawFilenames.length) || 4));
    const titleEl = $('dl-raw-title');
    if (titleEl) titleEl.textContent = formatRawTitle(rawCount);
    const items = [];
    for (let i = 1; i <= rawCount; i++) {
      const box = document.createElement('div');
      box.className = 'dl-raw-item';
      const img = document.createElement('img');
      img.alt = 'Shot ' + i;
      img.src = urls[i - 1] || ('/api/sessions/' + id + '/download/raw' + i);
      const a = document.createElement('a');
      a.className = 'btn';
      a.setAttribute('download', '');
      a.href = '/api/sessions/' + id + '/download/raw' + i;
      a.textContent = I18n.t('dlRawBtn', { n: i });
      a.onclick = () => {
        if (Sfx) { Sfx.unlock(); Sfx.playTap(); Sfx.spawnBurst(a, { glyphs: ['✦', '♥'], count: 5 }); }
      };
      box.replaceChildren(img, a);
      items.push(box);
    }
    grid.replaceChildren(...items);
  }
  async function init() {
    I18n.LANGS.forEach((l) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn'; b.dataset.lang = l.code;
      const flagSvg = parseFlagSvg(I18n.FLAGS[l.code]);
      const lbl = document.createElement('span');
      lbl.textContent = l.label;
      const chk = document.createElement('span');
      chk.className = 'dl-lang-check';
      chk.setAttribute('aria-hidden', 'true');
      b.replaceChildren(...(flagSvg ? [flagSvg] : []), lbl, chk);
      b.onclick = () => {
        if (Sfx) { Sfx.unlock(); Sfx.playSparkle(); Sfx.spawnBurst(b, { glyphs: ['✦', '♥'], count: 5 }); }
        I18n.setLang(l.code); applyLang(); $('dl-lang-modal').classList.add('hidden');
      };
      $('dl-lang-grid').appendChild(b);
    });
    $('dl-lang-btn').onclick = () => { if (Sfx) { Sfx.unlock(); Sfx.playTap(); } $('dl-lang-modal').classList.remove('hidden'); };
    $('dl-lang-close').onclick = () => { if (Sfx) Sfx.playTap(); $('dl-lang-modal').classList.add('hidden'); };
    $('dl-lang-modal').onclick = (e) => { if (e.target === $('dl-lang-modal')) $('dl-lang-modal').classList.add('hidden'); };
    document.querySelector('.dl-head-icon')?.addEventListener('click', (e) => {
      if (Sfx) {
        Sfx.unlock();
        Sfx.playMascotGiggle();
        Sfx.spawnBurst(e.currentTarget, { glyphs: ['♥', '✦', '♪'], count: 7 });
        Sfx.pulsePop(e.currentTarget);
      }
    });
    applyLang();
    fetch('/api/state').then((r) => r.json()).then((st) => {
      if (st && st.theme) document.documentElement.dataset.theme = st.theme;
      if (st && st.animationsEnabled === false) document.documentElement.dataset.anim = 'off';
    }).catch(() => {});
    const m = location.pathname.match(/\/download\/([^/?#]+)/);
    let sid = '';
    try {
      sid = (m && decodeURIComponent(m[1])) || new URLSearchParams(location.search).get('id') || '';
    } catch (_e) {
      showNotFoundError();
      return;
    }
    if (!sid) { showNotFoundError(); return; }
    try {
      const res = await fetch('/api/sessions/' + encodeURIComponent(sid) + '/public', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '');
      const s = data.session || data;
      if (!s || !s.id) throw new Error('');
      currentSession = s;
      if (s.shopName) $('dl-shop').textContent = s.shopName;
      $('dl-frame').textContent = s.frameName || 'Photo Booth';
      const info = I18n.getLangInfo();
      $('dl-time').textContent = s.createdAt ? new Date(s.createdAt).toLocaleString(info.locale || 'th-TH') : '';
      const id = encodeURIComponent(s.id);
      $('dl-photo-img').src = s.photoUrl || ('/api/sessions/' + id + '/download/photo');
      $('dl-photo-btn').href = '/api/sessions/' + id + '/download/photo';
      $('dl-photo-btn').onclick = () => {
        if (Sfx) { Sfx.unlock(); Sfx.playSparkle(); Sfx.spawnBurst($('dl-photo-btn'), { glyphs: ['♥', '✦', '★'], count: 8 }); }
      };
      $('dl-gif-btn').onclick = () => {
        if (Sfx) { Sfx.unlock(); Sfx.playSparkle(); Sfx.spawnBurst($('dl-gif-btn'), { glyphs: ['♪', '✦', '♥'], count: 8 }); }
      };
      const shareMsg = $('dl-share-msg');
      const sb = $('dl-share-btn');
      if (navigator.share && navigator.canShare) {
        sb.classList.remove('hidden');
        let isSharing = false;
        sb.onclick = async () => {
          if (isSharing) return;
          if (Sfx) { Sfx.unlock(); Sfx.playSparkle(); Sfx.spawnBurst(sb, { glyphs: ['♥', '✦'], count: 7 }); }
          isSharing = true;
          sb.disabled = true;
          try {
            const imgRes = await fetch($('dl-photo-btn').href);
            if (!imgRes.ok) throw new Error('HTTP ' + imgRes.status);
            const blob = await imgRes.blob();
            const file = new File([blob], 'baan-krob-' + s.id + '.png', { type: 'image/png' });
            if (navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: s.shopName || 'Photo Booth' });
            else await navigator.share({ title: s.shopName || 'Photo Booth', url: location.href });
          } catch (_e) {
            if (shareMsg) { shareMsg.textContent = I18n.t('dlShareFallback'); shareMsg.classList.remove('hidden'); }
          } finally {
            isSharing = false;
            sb.disabled = false;
          }
        };
      }
      const mp4Card = $('dl-mp4-card');
      if (mp4Card && s.mp4Url) {
        $('dl-mp4-video').src = s.mp4Url;
        $('dl-mp4-btn').href = '/api/sessions/' + id + '/download/mp4';
        $('dl-mp4-btn').onclick = () => {
          if (Sfx) { Sfx.unlock(); Sfx.playSparkle(); Sfx.spawnBurst($('dl-mp4-btn'), { glyphs: ['★', '♥'], count: 8 }); }
        };
        mp4Card.classList.remove('hidden');
      } else if (mp4Card) {
        mp4Card.classList.add('hidden');
      }
      const gifCard = $('dl-gif-img').closest('.dl-card');
      if (s.gifUrl) {
        $('dl-gif-img').src = s.gifUrl;
        $('dl-gif-btn').href = '/api/sessions/' + id + '/download/gif';
        if (gifCard) gifCard.classList.remove('hidden');
      } else if (gifCard) {
        gifCard.classList.add('hidden');
      }
      renderRawLinks(s);
      if ($('dl-zip-btn')) {
        $('dl-zip-btn').href = '/api/sessions/' + id + '/download/zip';
        $('dl-zip-btn').onclick = () => {
          if (Sfx) { Sfx.unlock(); Sfx.playSparkle(); Sfx.spawnBurst($('dl-zip-btn'), { glyphs: ['★', '♥', '✦'], count: 9 }); }
        };
      }
      const socialCard = $('dl-social-card');
      const handle = String(s.socialHandle || '').trim();
      const hashtag = String(s.socialHashtag || '').trim();
      if (socialCard && (handle || hashtag)) {
        const hEl = $('dl-social-handle');
        const tEl = $('dl-social-tag');
        const cBtn = $('dl-copy-tag-btn');
        if (hEl) { hEl.textContent = handle; hEl.classList.toggle('hidden', !handle); }
        if (tEl) { tEl.textContent = hashtag; tEl.classList.toggle('hidden', !hashtag); }
        if (cBtn && hashtag) {
          cBtn.classList.remove('hidden');
          cBtn.onclick = async () => {
            if (Sfx) { Sfx.unlock(); Sfx.playSparkle(); }
            try { await navigator.clipboard.writeText(hashtag); cBtn.textContent = I18n.t('dlCopiedTag'); } catch (_e) {}
          };
        }
        socialCard.classList.remove('hidden');
      }
      $('dl-loading').classList.add('hidden'); $('dl-content').classList.remove('hidden');
    } catch (_e) { $('dl-loading').classList.add('hidden'); $('dl-error').classList.remove('hidden'); }
  }
  init();
})();
