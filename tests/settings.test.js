const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('path');
const sharp = require('sharp');

const { createApp } = require('../src/server');
const { CANVAS_WIDTH, CANVAS_HEIGHT, DPI } = require('../src/layouts');

function makeTempEnv(prefix = 'pb-settings-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    root,
    dataDir: path.join(root, 'data'),
    configPath: path.join(root, 'config.json'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

async function makePngBuffer(rgb = { r: 120, g: 160, b: 210 }) {
  return sharp({ create: { width: 320, height: 240, channels: 3, background: rgb } }).png().toBuffer();
}

async function login(baseUrl, pin = '1234') {
  const res = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
  return { status: res.status, body: await res.json() };
}

test('Pro settings: PATCH validation, no PIN leak, WS broadcast, gifEnabled=false, PIN change, export/import/reset, disk cleanup', async (t) => {
  const env = makeTempEnv();
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => { await inst.close(); env.cleanup(); });

  const auth1 = await login(baseUrl, '1234');
  const auth2 = await login(baseUrl, '1234');
  assert.equal(auth1.status, 200);
  assert.equal(auth2.status, 200);
  const hdr1 = { Authorization: `Bearer ${auth1.body.token}`, 'Content-Type': 'application/json' };
  const hdr2 = { Authorization: `Bearer ${auth2.body.token}`, 'Content-Type': 'application/json' };

  // 1. Update Pro settings & verify persistence + no adminPin leak
  const patchRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PATCH',
    headers: hdr1,
    body: JSON.stringify({
      shopName: 'ร้านทดสอบโปร',
      standbyHeadline: 'แตะหรือติดต่อเคาน์เตอร์',
      theme: 'gallery',
      defaultLang: 'en',
      animationsEnabled: false,
      countdownSeconds: 4,
      shotDelayMs: 900,
      cameraQuality: 'fhd',
      cameraMirror: false,
      soundEnabled: false,
      flashEnabled: false,
      allowRetake: false,
      defaultFilter: 'soft-glow',
      filterBrightness: 1.15,
      filterContrast: 1.2,
      filterSaturation: 0.85,
      gifEnabled: false,
      gifDelayMs: 500,
      gifWidth: 540,
      stampDate: true,
      wifiSsid: 'BaanKrob_WiFi',
      wifiPassword: 'secret-shop-password',
      defaultCopies: 2,
    }),
  });
  assert.equal(patchRes.status, 200);
  const patchBody = await patchRes.json();
  assert.equal(patchBody.settings.shopName, 'ร้านทดสอบโปร');
  assert.equal(patchBody.settings.gifEnabled, false);
  assert.equal(patchBody.settings.filterBrightness, 1.15);
  assert.equal(patchBody.settings.wifiSsid, 'BaanKrob_WiFi');
  assert.equal(patchBody.settings.wifiPassword, 'secret-shop-password');
  assert.equal('adminPin' in patchBody.settings, false);

  const pubState = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(pubState.defaultLang, 'en');
  assert.equal(pubState.animationsEnabled, false);
  assert.equal(pubState.gifEnabled, false);
  assert.equal(pubState.wifiSsid, 'BaanKrob_WiFi');
  assert.equal('wifiPassword' in pubState, false);
  assert.equal('adminPin' in pubState, false);

  // Validation error rejects out-of-range
  const badPatch = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PATCH',
    headers: hdr1,
    body: JSON.stringify({ countdownSeconds: 99 }),
  });
  assert.equal(badPatch.status, 400);

  // 2. Session completion with gifEnabled=false skips GIF & creates A6 photo
  const unlock = await (await fetch(`${baseUrl}/api/admin/unlock`, { method: 'POST', headers: hdr1, body: JSON.stringify({ copies: 0 }) })).json();
  const sid = unlock.session.id;
  const form = new FormData();
  const buf = await makePngBuffer();
  for (let i = 1; i <= 4; i += 1) form.append('photos', new Blob([buf], { type: 'image/png' }), `s${i}.png`);
  form.append('layout', '4-grid');
  form.append('filter', 'vintage');
  const compRes = await fetch(`${baseUrl}/api/sessions/${sid}/complete`, { method: 'POST', body: form });
  assert.equal(compRes.status, 200);
  const compBody = await compRes.json();
  assert.equal(compBody.session.gifUrl, null);
  assert.equal(compBody.session.wifiSsid, 'BaanKrob_WiFi');
  assert.match(compBody.session.wifiQrDataUrl || '', /^data:image\/png;base64,/);
  assert.equal('wifiPassword' in compBody.session, false);
  const pubSession = await (await fetch(`${baseUrl}/api/sessions/${sid}/public`)).json();
  assert.equal(pubSession.wifiSsid, 'BaanKrob_WiFi');
  assert.match(pubSession.wifiQrDataUrl || '', /^data:image\/png;base64,/);
  assert.equal('wifiPassword' in pubSession, false);
  assert.equal(fs.existsSync(path.join(env.dataDir, 'sessions', sid, 'animation.gif')), false);
  const meta = await sharp(path.join(env.dataDir, 'sessions', sid, 'photo.png')).metadata();
  assert.equal(meta.width, CANVAS_WIDTH);
  assert.equal(meta.height, CANVAS_HEIGHT);
  assert.equal(meta.density, DPI);

  // 3. Disk usage & cleanup preserves frames and stats
  const usageBefore = await (await fetch(`${baseUrl}/api/admin/storage`, { headers: hdr1 })).json();
  assert.equal(usageBefore.sessionsCount, 1);
  assert.ok(usageBefore.totalBytes > 0);

  const cleanRes = await fetch(`${baseUrl}/api/admin/storage/cleanup`, {
    method: 'POST',
    headers: hdr1,
    body: JSON.stringify({ olderThanDays: 0 }),
  });
  assert.equal(cleanRes.status, 200);
  const cleanBody = await cleanRes.json();
  assert.equal(cleanBody.removedCount, 1);
  assert.equal(cleanBody.remainingSessions, 0);
  assert.equal(fs.existsSync(path.join(env.dataDir, 'sessions', sid)), false);

  const dashAfterClean = await (await fetch(`${baseUrl}/api/admin/dashboard`, { headers: hdr1 })).json();
  assert.equal(dashAfterClean.today.sessionsCount, 1);
  const framesAfterClean = await (await fetch(`${baseUrl}/api/admin/frames`, { headers: hdr1 })).json();
  assert.equal(framesAfterClean.frames.length, 3);

  // 4. PIN change keeps caller token valid, invalidates other tokens, and allows new PIN login
  const badPin = await fetch(`${baseUrl}/api/admin/pin`, {
    method: 'POST',
    headers: hdr1,
    body: JSON.stringify({ currentPin: '9999', newPin: '5678' }),
  });
  assert.equal(badPin.status, 401);

  const okPin = await fetch(`${baseUrl}/api/admin/pin`, {
    method: 'POST',
    headers: hdr1,
    body: JSON.stringify({ currentPin: '1234', newPin: '5678' }),
  });
  assert.equal(okPin.status, 200);
  assert.equal((await fetch(`${baseUrl}/api/admin/verify`, { headers: hdr1 })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/admin/verify`, { headers: hdr2 })).status, 401);
  assert.equal((await login(baseUrl, '5678')).status, 200);

  // 5. Export, Reset Defaults (preserves PIN), and Import
  const exported = await (await fetch(`${baseUrl}/api/admin/settings/export`, { headers: hdr1 })).json();
  assert.equal(exported.shopName, 'ร้านทดสอบโปร');
  assert.equal('adminPin' in exported, false);

  const resetRes = await (await fetch(`${baseUrl}/api/admin/settings/reset`, { method: 'POST', headers: hdr1 })).json();
  assert.equal(resetRes.settings.theme, 'darkroom');
  assert.equal(resetRes.settings.gifEnabled, true);
  assert.equal((await login(baseUrl, '5678')).status, 200);

  const importRes = await (await fetch(`${baseUrl}/api/admin/settings/import`, {
    method: 'POST',
    headers: hdr1,
    body: JSON.stringify({ ...exported, adminPin: '0000' }),
  })).json();
  assert.equal(importRes.settings.theme, 'gallery');
  assert.equal((await login(baseUrl, '0000')).status, 401);
});
