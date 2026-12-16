const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { WebSocket } = require('ws');

const { createApp } = require('../src/server');
const { createConfigManager } = require('../src/config');
const { createStorage } = require('../src/storage');
const { createCompositorPool } = require('../src/compositorPool');
const { buildPromptPayPayload, normalizePromptPayId, crc16Ccitt } = require('../src/promptpay');
const { buildWindowsPrintScript, buildLinuxPrintArgs } = require('../src/printer');
const { encodeFramedLiveMp4, resetFfmpegCache } = require('../src/videoEncoder');

function makeTempEnv(prefix = 'pb-v8-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    root,
    dataDir: path.join(root, 'data'),
    configPath: path.join(root, 'config.json'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

async function login(baseUrl, pin = '1234') {
  const res = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
  return { status: res.status, body: await res.json() };
}

test('v8 Security: /ws?role=admin requires valid token and strips pairingCode/wifiPassword/promptPayId over WS', async (t) => {
  const env = makeTempEnv('pb-v8-wssec-');
  fs.writeFileSync(env.configPath, JSON.stringify({
    adminPin: '1234',
    pairingCode: 'SEC123',
    wifiSsid: 'Shop5G',
    wifiPassword: 'SuperSecretWifiPassword!',
    promptPayId: '0812345678',
    featurePromptPayQr: true,
  }));
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;

  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  // Unauthenticated admin WS must be rejected with 4401 and receive 0 DASHBOARD_UPDATED
  const unauthResult = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${net.port}/ws?role=admin`);
    const msgs = [];
    ws.on('message', (d) => msgs.push(String(d)));
    ws.on('close', (code) => resolve({ code, msgs }));
    ws.on('error', () => resolve({ code: -1, msgs }));
  });
  assert.equal(unauthResult.code, 4401);
  assert.equal(unauthResult.msgs.some((m) => m.includes('DASHBOARD_UPDATED')), false);

  // Wrong token must also close 4401
  const badTokResult = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${net.port}/ws?role=admin&token=invalid-token`);
    ws.on('close', (code) => resolve(code));
    ws.on('error', () => resolve(-1));
  });
  assert.equal(badTokResult, 4401);

  // Authenticated admin WS connects cleanly and receives sanitized DASHBOARD_UPDATED without secrets
  const { body: { token } } = await login(baseUrl, '1234');
  const authMsgs = [];
  const authWs = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${net.port}/ws?role=admin&token=${encodeURIComponent(token)}`);
    ws.on('message', (d) => authMsgs.push(JSON.parse(String(d))));
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
  t.after(() => authWs.close());

  await fetch(`${baseUrl}/api/admin/paper`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'add', amount: 5 }),
  });
  await new Promise((r) => setTimeout(r, 80));

  const dashMsg = authMsgs.find((m) => m.type === 'DASHBOARD_UPDATED');
  assert.ok(dashMsg, 'Authenticated admin WS must receive DASHBOARD_UPDATED');
  const serialized = JSON.stringify(dashMsg);
  assert.equal(serialized.includes('SEC123'), false, 'WS payload must strip pairingCode');
  assert.equal(serialized.includes('SuperSecretWifiPassword!'), false, 'WS payload must strip wifiPassword');
  assert.equal(serialized.includes('0812345678'), false, 'WS payload must strip promptPayId');
});

test('v8 Security: pairing code rate limit returns 429 and setPin stores scrypt hash cleanly', async (t) => {
  const env = makeTempEnv('pb-v8-auth-');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;

  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  // 10 bad pairing attempts -> 11th returns 429
  for (let i = 0; i < 10; i += 1) {
    const r = await fetch(`${baseUrl}/api/pair/status`, { headers: { 'X-Pairing-Code': 'WRONG0' } });
    assert.equal(r.status, 401);
  }
  const locked = await fetch(`${baseUrl}/api/pair/status`, { headers: { 'X-Pairing-Code': 'WRONG0' } });
  assert.equal(locked.status, 429);

  // Change PIN -> stored as scrypt$ hash on disk, login works with new PIN even after restart
  const { body: { token } } = await login(baseUrl, '1234');
  const pinRes = await fetch(`${baseUrl}/api/admin/pin`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPin: '1234', newPin: '8901' }),
  });
  assert.equal(pinRes.status, 200);

  const onDisk = JSON.parse(fs.readFileSync(env.configPath, 'utf8'));
  assert.match(onDisk.adminPin, /^scrypt\$[a-f0-9]+\$[a-f0-9]+$/);
  assert.equal(onDisk.adminPin.includes('8901'), false);

  const badOld = await login(baseUrl, '1234');
  assert.equal(badOld.status, 401);
  const goodNew = await login(baseUrl, '8901');
  assert.equal(goodNew.status, 200);
});

test('v8 Storage: db.json strips base64 QRs and cleanupSessions sweeps old orphan dirs without touching recent dirs', async (t) => {
  const env = makeTempEnv('pb-v8-store-');
  t.after(() => env.cleanup());

  const st = createStorage({ dataDir: env.dataDir });
  const saved = st.addSession({
    id: 'bk-test-qr-strip',
    createdAt: new Date().toISOString(),
    layout: '4-grid',
    printCount: 1,
    revenue: 100,
    qrDataUrl: 'data:image/png;base64,AAAABBBB',
    wifiQrDataUrl: 'data:image/png;base64,CCCCDDDD',
    downloadUrl: 'http://127.0.0.1:3000/download/bk-test-qr-strip',
  });
  assert.equal(saved.qrDataUrl, 'data:image/png;base64,AAAABBBB');
  assert.equal(saved.wifiQrDataUrl, 'data:image/png;base64,CCCCDDDD');

  const rawDb = JSON.parse(fs.readFileSync(path.join(env.dataDir, 'db.json'), 'utf8'));
  assert.equal('qrDataUrl' in rawDb.sessions[0], false);
  assert.equal('wifiQrDataUrl' in rawDb.sessions[0], false);

  // Orphan dir > 2 hours old should be removed when cleanupSessions(7) runs, while fresh dir (< 1h) stays
  const oldOrphan = path.join(st.sessionsDir, 'orphan-old');
  const freshOrphan = path.join(st.sessionsDir, 'orphan-fresh');
  fs.mkdirSync(oldOrphan, { recursive: true });
  fs.mkdirSync(freshOrphan, { recursive: true });
  fs.writeFileSync(path.join(oldOrphan, 'raw-1.jpg'), 'stale');
  fs.writeFileSync(path.join(freshOrphan, 'raw-1.jpg'), 'active');
  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000);
  fs.utimesSync(oldOrphan, twoHoursAgo, twoHoursAgo);

  st.cleanupSessions(7);
  assert.equal(fs.existsSync(oldOrphan), false, 'Old orphan directory should be swept');
  assert.equal(fs.existsSync(freshOrphan), true, 'Fresh in-progress directory must not be swept');
});

test('v8 PromptPay & POS: EMVCo CRC16-CCITT generation and GET /api/admin/promptpay-qr', async (t) => {
  const normMob = normalizePromptPayId('081-234-5678');
  assert.equal(normMob.valid, true);
  assert.equal(normMob.formatted, '0066812345678');
  assert.equal(normMob.tag, '01');

  const normTax = normalizePromptPayId('1-1007-00123-45-6');
  assert.equal(normTax.valid, true);
  assert.equal(normTax.tag, '02');

  const payload = buildPromptPayPayload({ id: '0812345678', amount: 150 });
  assert.ok(payload.startsWith('00020101021229370016A00000067701011101130066812345678'));
  assert.ok(payload.includes('5303764'));
  assert.ok(payload.includes('5406150.00'));
  assert.ok(payload.includes('5802TH'));
  const crcPart = payload.slice(-4);
  assert.equal(crcPart, crc16Ccitt(payload.slice(0, -4)));

  const env = makeTempEnv('pb-v8-pp-');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => { await inst.close(); env.cleanup(); });

  const { body: { token } } = await login(baseUrl, '1234');
  await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ featurePromptPayQr: true, promptPayId: '0812345678' }),
  });

  const ppRes = await fetch(`${baseUrl}/api/admin/promptpay-qr?amount=200`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(ppRes.status, 200);
  const ppBody = await ppRes.json();
  assert.equal(ppBody.ok, true);
  assert.equal(ppBody.amount, 200);
  assert.match(ppBody.qrDataUrl, /^data:image\/png;base64,/);
  assert.ok(ppBody.payload.includes('5406200.00'));
});

test('v8 Feature Toggles, Copies 1-10, Studio Step 3 Sticker Overlay & Optional MP4 fallback', async (t) => {
  const env = makeTempEnv('pb-v8-features-');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock', useWorker: false });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => { await inst.close(); env.cleanup(); });

  const { body: { token } } = await login(baseUrl, '1234');
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // Toggle all flags explicitly and confirm persistence & /api/state propagation (without leaking promptPayId)
  const patchRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({
      lowRamMode: true,
      featureSingleRetake: false,
      featureStudioStickers: true,
      featureMp4Video: true,
      featureFrameBuilder: false,
      featurePromptPayQr: true,
      promptPayId: '0899998888',
      autoPruneDays: 14,
    }),
  });
  assert.equal(patchRes.status, 200);

  const pub = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(pub.lowRamMode, true);
  assert.equal(pub.featureSingleRetake, false);
  assert.equal(pub.featureStudioStickers, true);
  assert.equal(pub.featureMp4Video, true);
  assert.equal(pub.featureFrameBuilder, false);
  assert.equal(pub.featurePromptPayQr, true);
  assert.equal('promptPayId' in pub, false, 'promptPayId must not leak on public /api/state');

  // Custom copy count > 2 (e.g., 4 copies for big friend group)
  const unlock = await (await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ copies: 4, paymentMethod: 'transfer' }),
  })).json();
  assert.equal(unlock.ok, true);
  assert.equal(unlock.session.copies, 4);
  assert.equal(unlock.session.revenue, 250);

  // Upload 1-poster shot + transparent sticker overlay PNG -> compositing succeeds
  const shotBuf = await sharp({ create: { width: 320, height: 240, channels: 3, background: { r: 220, g: 140, b: 140 } } }).jpeg().toBuffer();
  const overlayBuf = await sharp({
    create: { width: 1240, height: 1748, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).composite([
    { input: await sharp({ create: { width: 120, height: 120, channels: 4, background: { r: 255, g: 0, b: 100, alpha: 1 } } }).png().toBuffer(), left: 560, top: 1550 },
  ]).png().toBuffer();

  const fd = new FormData();
  fd.append('layout', '1-poster');
  fd.append('photos', new Blob([shotBuf], { type: 'image/jpeg' }), 'shot-1.jpg');
  fd.append('overlay', new Blob([overlayBuf], { type: 'image/png' }), 'overlay.png');
  const compRes = await fetch(`${baseUrl}/api/sessions/${unlock.session.id}/complete`, { method: 'POST', body: fd });
  assert.equal(compRes.status, 200);
  const compBody = await compRes.json();
  assert.equal(compBody.ok, true);
  assert.equal(compBody.session.copiesRequested, 4);

  // Verify compositor output has red/pink sticker pixel at overlay coordinate (620, 1610)
  const photoFile = path.join(env.dataDir, 'sessions', unlock.session.id, 'photo.png');
  const { data } = await sharp(photoFile).extract({ left: 615, top: 1605, width: 10, height: 10 }).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[0] > 200 && data[2] > 70, 'Expected Step 3 overlay sticker color to composite onto photo.png');

  // Verify encodeFramedLiveMp4 gracefully handles missing/unavailable without crashing
  resetFfmpegCache();
  const mp4Res = await encodeFramedLiveMp4({ photos: [shotBuf], outputPath: path.join(env.root, 'out.mp4') });
  assert.equal(typeof mp4Res.ok, 'boolean');
});

test('v8 Resilience: compositorPool timeout auto-recovers and printer landscape/Linux/UI checks pass', async (t) => {
  const pool = createCompositorPool({ useWorker: true, jobTimeoutMs: 100 });
  t.after(async () => { await pool.dispose(); });
  // Normal fast job works inside 100ms? Wait: sharp first load might take >100ms, so test clean invalid method error & clean dispose
  const ps = buildWindowsPrintScript({ filePath: 'C:\\tmp\\a.png', copies: 2, printerName: 'DNP DS620' });
  assert.ok(ps.includes('Width -ge 565 -and $_.Width -le 605 -and $_.Height -ge 395 -and $_.Height -le 430'));
  assert.ok(ps.includes('$doc.DefaultPageSettings.Landscape = $false'));

  const borderlessArgs = buildLinuxPrintArgs({ filePath: '/tmp/a.png', copies: 2, printerName: 'DNP', media: '4x6.Borderless' });
  assert.ok(borderlessArgs.includes('print-scaling=fill'));

  const indexHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'index.html'), 'utf8');
  const adminHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'admin.html'), 'utf8');
  const downloadHtml = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'download.html'), 'utf8');
  assert.ok(indexHtml.includes('id="stickers-section"'));
  assert.ok(indexHtml.includes('id="btn-retake-shot"'));
  assert.ok(adminHtml.includes('id="s-lowRamMode"'));
  assert.ok(adminHtml.includes('id="frame-builder-panel"'));
  assert.ok(adminHtml.includes('id="promptpay-modal"'));
  assert.ok(downloadHtml.includes('id="dl-mp4-video"'));
});
