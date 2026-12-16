const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const WebSocket = require('ws');

const { createApp } = require('../src/server');
const { createStateMachine } = require('../src/stateMachine');
const { createStorage } = require('../src/storage');
const { loadConfig } = require('../src/config');
const { buildWindowsPrintScript } = require('../src/printer');
const { validateFramePng, generateGif } = require('../src/compositor');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function makeTempEnv(prefix = 'pb-audit20-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    root,
    dataDir: path.join(root, 'data'),
    configPath: path.join(root, 'config.json'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const msgs = [];
    ws.on('message', (d) => { try { msgs.push(JSON.parse(String(d))); } catch {} });
    ws.once('open', () => resolve({ ws, msgs }));
    ws.once('error', reject);
  });
}

async function login(baseUrl, pin = '1234') {
  const res = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
  return { status: res.status, body: await res.json() };
}

test('Bug 1 & Bug 2: multibyte PIN does not crash 500 and DASHBOARD_UPDATED is restricted to admin WS only', async (t) => {
  const env = makeTempEnv('pb-b12-');
  fs.writeFileSync(env.configPath, JSON.stringify({
    adminPin: '1234',
    pairingCode: 'PAIR01',
    wifiSsid: 'ShopWifi',
    wifiPassword: 'SecretWifiPassword!',
  }));
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;

  const { body: { token } } = await login(baseUrl, '1234');
  const kiosk = await connectWs(`ws://127.0.0.1:${net.port}/ws?role=kiosk`);
  const admin = await connectWs(`ws://127.0.0.1:${net.port}/ws?role=admin&token=${encodeURIComponent(token)}`);

  t.after(async () => {
    kiosk.ws.close();
    admin.ws.close();
    await inst.close();
    env.cleanup();
  });

  // Bug 1: same char length (4 chars / 6 chars), different UTF-8 byte length
  const badLogin = await login(baseUrl, 'กขคง');
  assert.equal(badLogin.status, 401);
  const badPair = await fetch(`${baseUrl}/api/pair/status`, { headers: { 'X-Pairing-Code': 'éàüöñç' } });
  assert.equal(badPair.status, 401);

  // Bug 2: trigger syncDash() via paper update
  const paperRes = await fetch(`${baseUrl}/api/admin/paper`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'add', amount: 10 }),
  });
  assert.equal(paperRes.status, 200);
  await new Promise((r) => setTimeout(r, 80));

  assert.ok(admin.msgs.some((m) => m.type === 'DASHBOARD_UPDATED'), 'Admin WS receives DASHBOARD_UPDATED');
  assert.equal(kiosk.msgs.some((m) => m.type === 'DASHBOARD_UPDATED'), false, 'Kiosk WS must not receive DASHBOARD_UPDATED');
  assert.equal(JSON.stringify(kiosk.msgs).includes('SecretWifiPassword!'), false);
  assert.equal(JSON.stringify(kiosk.msgs).includes('PAIR01'), false);
});

test('Bug 3 & Bug 4: forceReset mid-processing prevents ghost save and paymentMethod=free enforces 0 revenue', async (t) => {
  const env = makeTempEnv('pb-b34-');
  const sm2 = createStateMachine();
  const sFree = sm2.unlock({ copies: 1, revenue: 100, paymentMethod: 'free' });
  assert.equal(sFree.revenue, 0);
  assert.equal(sFree.paymentMethod, 'free');
  assert.throws(() => sm2.unlock({ copies: 1 }), /ไม่สามารถ/);

  const fakeCompositor = {
    async compositeA6({ outputPath }) {
      // Simulate admin clicking Force Reset mid-compositing
      inst.stateMachine.forceReset();
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, 'fake');
      return { width: 1240, height: 1748 };
    },
    async generateFramedLiveGif() {},
    async generateGif() {},
    async generateThumbnail() {},
    async dispose() {},
  };

  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock', compositor: fakeCompositor });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;

  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  const { body: { token } } = await login(baseUrl);
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // Contradictory API unlock rejected with 400
  const badUnlock = await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ copies: 1, priceOverride: 100, paymentMethod: 'free' }),
  });
  assert.equal(badUnlock.status, 400);

  // Valid unlock -> forceReset during /complete must abort cleanly without ghost session
  const unlock = await (await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ copies: 1 }),
  })).json();

  const img = await sharp({ create: { width: 80, height: 60, channels: 3, background: { r: 200, g: 50, b: 50 } } }).png().toBuffer();
  const fd = new FormData();
  fd.append('layout', '1-poster');
  fd.append('photos', new Blob([img], { type: 'image/png' }), 'shot-1.png');

  const compRes = await fetch(`${baseUrl}/api/sessions/${unlock.session.id}/complete`, { method: 'POST', body: fd });
  assert.equal(compRes.status, 409);
  assert.equal(inst.storage.getSessions().length, 0);
  assert.equal(inst.stateMachine.getState(), 'STANDBY');
});

test('Bug 5, Bug 6 & Bug 10: storage cleanup empty id safety, shift completion timestamp, and frame delete traversal guard', (t) => {
  const env = makeTempEnv('pb-b5610-');
  t.after(() => env.cleanup());

  const outsideFile = path.join(env.root, 'keep-me.txt');
  fs.writeFileSync(outsideFile, 'important');

  const st = createStorage({ dataDir: env.dataDir });
  const activeDir = path.join(st.sessionsDir, 'valid-active-session');
  fs.mkdirSync(activeDir, { recursive: true });
  fs.writeFileSync(path.join(activeDir, 'photo.png'), 'ok');

  // Bug 5: old corrupt session with empty id must NOT wipe valid sessionsDir
  st.addSession({ id: '', createdAt: '2020-01-01T00:00:00.000Z', completedAt: '2020-01-01T00:00:00.000Z', layout: '1-poster', printCount: 0, revenue: 0 });
  st.addSession({ id: 'valid-active-session', createdAt: new Date().toISOString(), completedAt: new Date().toISOString(), layout: '1-poster', printCount: 1, revenue: 100 });
  st.cleanupSessions(7);
  assert.equal(fs.existsSync(st.sessionsDir), true);
  assert.equal(fs.existsSync(path.join(activeDir, 'photo.png')), true);

  // Bug 6: close empty shift, then complete a session whose createdAt was before closeShift
  const beforeCloseIso = new Date(Date.now() - 10_000).toISOString();
  st.closeShift({ openingCash: 0, actualCash: 0 });
  const afterCloseIso = new Date(Date.now() + 5000).toISOString();
  st.addSession({
    id: 'unlocked-earlier-completed-now',
    createdAt: beforeCloseIso,
    completedAt: afterCloseIso,
    layout: '4-grid',
    printCount: 1,
    revenue: 100,
    cost: 15,
    paymentMethod: 'cash',
  });
  const shiftSummary = st.getCurrentShiftSummary();
  assert.equal(shiftSummary.sessionsCount, 1);
  assert.equal(shiftSummary.revenue, 100);

  // Bug 10: frame deletion with malicious filename must not traverse outside framesDir
  st.addFrame({ id: 'bad-frame', name: 'Bad', layout: '4-grid', filename: '../keep-me.txt', url: '/media/frames/bad.png', active: true });
  st.deleteFrame('bad-frame');
  assert.equal(fs.existsSync(outsideFile), true);
});

test('Bug 7, Bug 8 & Bug 9: CSV formula neutralization, blank frame rename rejection, and print retry containment', async (t) => {
  const env = makeTempEnv('pb-b789-');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;

  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  const { body: { token } } = await login(baseUrl);
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // Bug 7: CSV injection escape
  inst.storage.addSession({
    id: 'csv-1',
    createdAt: new Date().toISOString(),
    layout: '4-grid',
    filter: 'natural',
    frameName: '=CMD("calc")',
    printCount: 1,
    revenue: 100,
    cost: 15,
    paymentMethod: 'cash',
  });
  const csvRes = await fetch(`${baseUrl}/api/admin/analytics/export?range=all`, { headers: { Authorization: `Bearer ${token}` } });
  const csvText = await csvRes.text();
  assert.ok(csvText.includes('"\'=CMD(""calc"")"'), 'CSV cell starting with = must be single-quote escaped');

  // Bug 8: blank frame name PATCH rejected with 400
  const frameId = inst.storage.getFrames()[0].id;
  const badPatch = await fetch(`${baseUrl}/api/admin/frames/${frameId}`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ name: '   ' }),
  });
  assert.equal(badPatch.status, 400);

  // Bug 9: out-of-dataDir print retry blocked
  const outsideFile = path.join(env.root, 'outside.png');
  fs.writeFileSync(outsideFile, 'not-in-datadir');
  const badJob = inst.storage.addPrintJob({ sessionId: 'x', type: 'session', filePath: outsideFile, copies: 1 });
  const retryRes = await fetch(`${baseUrl}/api/admin/print-jobs/${badJob.id}/retry`, { method: 'POST', headers: auth });
  assert.equal(retryRes.status, 400);
});

test('Bug 11, Bug 12 & Bug 13: loadConfig range validation, Windows print script hardening, compositor bounds', async (t) => {
  const env = makeTempEnv('pb-b111213-');
  t.after(() => env.cleanup());

  // Bug 11: out-of-range disk values clamped back to defaults
  fs.writeFileSync(env.configPath, JSON.stringify({ countdownSeconds: 999, port: 22, filterBrightness: -5 }));
  const cfg = loadConfig({ dataDir: env.dataDir, configPath: env.configPath });
  assert.equal(cfg.countdownSeconds, 3);
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.filterBrightness, 1.03);

  // Explicit test option override still honored
  const optCfg = loadConfig({ dataDir: env.dataDir, configPath: env.configPath, idleTimeoutSeconds: 0.35 });
  assert.equal(optCfg.idleTimeoutSeconds, 0.35);

  // Bug 12: copies clamped [1,99] & newlines stripped from printerName
  const ps = buildWindowsPrintScript({
    filePath: path.join(env.root, 'shot.png'),
    copies: 5000,
    printerName: "MyPrinter'\nWrite-Output 'pwn",
  });
  assert.ok(ps.includes('$doc.PrinterSettings.Copies = 99'));
  assert.equal(ps.includes("MyPrinter'\n"), false);

  // Bug 13: validateFramePng edge slot & generateGif minimum clamp
  const png = await sharp({ create: { width: 100, height: 80, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } }).png().toBuffer();
  const val = await validateFramePng(png, '4-grid');
  assert.equal(val.valid, true);
  const outGif = path.join(env.root, 'tiny.gif');
  const gRes = await generateGif({ photos: [png], outputPath: outGif, width: 10 });
  assert.equal(gRes.width, 64);
  assert.equal(fs.existsSync(outGif), true);
});

test('Bugs 14–20 + CSS/DOM Hygiene: zero innerHTML in kiosk/download, pruned dead CSS, and lifecycle guards', () => {
  const kioskJs = fs.readFileSync(path.join(PROJECT_ROOT, 'public', 'kiosk.js'), 'utf8');
  const downloadJs = fs.readFileSync(path.join(PROJECT_ROOT, 'public', 'download.js'), 'utf8');
  const adminJs = fs.readFileSync(path.join(PROJECT_ROOT, 'public', 'admin.js'), 'utf8');
  const baseCss = fs.readFileSync(path.join(PROJECT_ROOT, 'public', 'base.css'), 'utf8');
  const kioskCss = fs.readFileSync(path.join(PROJECT_ROOT, 'public', 'kiosk.css'), 'utf8');
  const downloadCss = fs.readFileSync(path.join(PROJECT_ROOT, 'public', 'download.css'), 'utf8');

  // Zero innerHTML in customer-facing scripts
  assert.equal(/\.innerHTML\s*=/.test(kioskJs), false, 'kiosk.js must not assign innerHTML');
  assert.equal(/\.innerHTML\s*=/.test(downloadJs), false, 'download.js must not assign innerHTML');

  // Bug 14–17 guards in kiosk.js
  assert.ok(kioskJs.includes('!useDemo && st.cfg.cameraMirror !== false'));
  assert.ok(kioskJs.includes('if (!capRes.ok)'));
  assert.ok(kioskJs.includes('st.wsReconnectTimer'));
  assert.ok(kioskJs.includes('myGen !== st.setupCamGen'));
  assert.ok(kioskJs.includes('clearAudioTimers'));

  // Bug 18 guards in download.js
  assert.ok(downloadJs.includes('decodeURIComponent(m[1])'));
  assert.ok(downloadJs.includes('isSharing'));

  // Bug 19–20 guards in admin.js
  assert.ok(adminJs.includes('S.settingsDirty'));
  assert.ok(adminJs.includes('URL.revokeObjectURL'));
  assert.ok(adminJs.includes('closeModal('));

  // Pruned dead CSS selectors
  for (const dead of ['.cam-os-bar', '.os-rec-pill', '.lcd-corner-tag', '.studio-canvas-meta', '.res-spark', '.rules-sub', '.dl-os-bar', '.dl-index-tag', '.dl-film-strip', '@keyframes recBlink']) {
    assert.equal(baseCss.includes(dead) || kioskCss.includes(dead) || downloadCss.includes(dead), false, `Dead CSS "${dead}" should be removed`);
  }
});
