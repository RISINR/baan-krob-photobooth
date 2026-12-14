const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { WebSocket } = require('ws');

const { createApp } = require('../src/server');
const { CANVAS_WIDTH, CANVAS_HEIGHT, DPI } = require('../src/layouts');

async function makePngBuffer(rgb) {
  return sharp({
    create: {
      width: 640,
      height: 480,
      channels: 3,
      background: rgb,
    },
  })
    .png()
    .toBuffer();
}

async function makeTransparentFrameBuffer() {
  return sharp({
    create: {
      width: CANVAS_WIDTH,
      height: CANVAS_HEIGHT,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .png()
    .toBuffer();
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const waiters = [];

    ws.on('message', (raw) => {
      let parsed;
      try {
        parsed = JSON.parse(String(raw));
      } catch (_) {
        return;
      }
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i];
        if (w.predicate(parsed)) {
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(parsed);
        }
      }
    });

    ws.once('open', () => resolve({ ws, messages, waitFor }));
    ws.once('error', reject);

    function waitFor(predicate, timeoutMs = 4000) {
      const existing = messages.find(predicate);
      if (existing) {
        return Promise.resolve(existing);
      }
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((item) => item.resolve === res);
          if (idx !== -1) waiters.splice(idx, 1);
          rej(new Error(`Timed out waiting for WS message after ${timeoutMs}ms`));
        }, timeoutMs);
        waiters.push({ predicate, resolve: res, timer });
      });
    }
  });
}

function extractLocalAssets(html) {
  const assets = [];
  const externalUrls = [];

  const linkRe = /<link\b[^>]*href=["']([^"']+)["'][^>]*>/gi;
  let match;
  while ((match = linkRe.exec(html)) !== null) {
    const href = match[1];
    if (/^https?:\/\//i.test(href) || href.startsWith('//')) {
      externalUrls.push(href);
    } else if (/\.css(\?.*)?$/i.test(href)) {
      assets.push(href);
    }
  }

  const scriptRe = /<script\b[^>]*src=["']([^"']+)["'][^>]*>/gi;
  while ((match = scriptRe.exec(html)) !== null) {
    const src = match[1];
    if (/^https?:\/\//i.test(src) || src.startsWith('//')) {
      externalUrls.push(src);
    } else if (/\.js(\?.*)?$/i.test(src)) {
      assets.push(src);
    }
  }

  return { assets, externalUrls };
}

test('full API, WebSocket, compositor, dry-run print, frame CRUD, and HTML pages smoke flow', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-api-'));
  const tmpDataDir = path.join(tmpRoot, 'data');
  const tmpConfigPath = path.join(tmpRoot, 'config.json');

  const appInstance = createApp({
    dataDir: tmpDataDir,
    configPath: tmpConfigPath,
    port: 0,
    printMode: 'mock',
  });

  const net = await appInstance.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;

  let wsClient = null;

  t.after(async () => {
    if (wsClient && wsClient.ws.readyState === WebSocket.OPEN) {
      wsClient.ws.terminate();
    }
    await appInstance.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  // 1. Public discovery endpoints
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.state, 'STANDBY');
  assert.equal(health.printMode, 'mock');

  const stateRes = await fetch(`${baseUrl}/api/state`);
  assert.equal(stateRes.status, 200);
  const stateBody = await stateRes.json();
  assert.equal(stateBody.state, 'STANDBY');
  assert.equal(typeof stateBody.idleTimeoutSeconds, 'number');
  assert.ok(['darkroom', 'gallery', 'zine'].includes(stateBody.theme));
  assert.ok(['6-pick-4', '4-direct'].includes(stateBody.captureMode));
  assert.equal(typeof stateBody.printerName, 'string');

  const layoutsRes = await fetch(`${baseUrl}/api/layouts`);
  assert.equal(layoutsRes.status, 200);
  const layoutsBody = await layoutsRes.json();
  assert.ok(layoutsBody.layouts['4-grid']);
  assert.ok(layoutsBody.layouts['dual-strip']);
  assert.ok(layoutsBody.filters.natural);

  const framesRes = await fetch(`${baseUrl}/api/frames?active=true`);
  assert.equal(framesRes.status, 200);
  const framesBody = await framesRes.json();
  assert.ok(Array.isArray(framesBody.frames));
  assert.ok(framesBody.frames.length >= 3, 'Expected seeded starter frames');
  const gridFrame = framesBody.frames.find((f) => f.layout === '4-grid');
  assert.ok(gridFrame, 'Expected at least one 4-grid starter frame');

  // 2. Reject complete while STANDBY
  const fakeCompleteRes = await fetch(`${baseUrl}/api/sessions/fake/complete`, {
    method: 'POST',
  });
  assert.ok(
    fakeCompleteRes.status === 403 || fakeCompleteRes.status === 409,
    `Expected 403/409 while STANDBY, got ${fakeCompleteRes.status}`
  );

  // 3. Admin auth checks
  const unauthDashRes = await fetch(`${baseUrl}/api/admin/dashboard`);
  assert.equal(unauthDashRes.status, 401);

  const unauthUnlockRes = await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ copies: 1 }),
  });
  assert.equal(unauthUnlockRes.status, 401);

  const badLoginRes = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: '9999' }),
  });
  assert.equal(badLoginRes.status, 401);

  const goodLoginRes = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: '1234' }),
  });
  assert.equal(goodLoginRes.status, 200);
  const { token } = await goodLoginRes.json();
  assert.ok(token, 'Expected admin Bearer token');

  const authHeaders = { Authorization: `Bearer ${token}` };

  // 4. WebSocket kiosk receives STATE_SYNC and UNLOCKED
  wsClient = await connectWs(`ws://127.0.0.1:${net.port}/ws?role=kiosk`);
  const syncMsg = await wsClient.waitFor((m) => m.type === 'STATE_SYNC');
  assert.equal(syncMsg.payload.state, 'STANDBY');

  const unlockRes = await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ copies: 2 }),
  });
  assert.equal(unlockRes.status, 200);
  const unlockBody = await unlockRes.json();
  assert.equal(unlockBody.state, 'UNLOCKED');
  const sessionId = unlockBody.session.id;
  assert.ok(sessionId);

  const unlockedWsMsg = await wsClient.waitFor(
    (m) => m.type === 'UNLOCKED' && m.payload?.session?.id === sessionId
  );
  assert.equal(unlockedWsMsg.payload.session.copies, 2);

  // 5. Kiosk capturing -> complete with 4 PNGs
  const capturingRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/capturing`, {
    method: 'POST',
  });
  assert.equal(capturingRes.status, 200);
  const capturingBody = await capturingRes.json();
  assert.equal(capturingBody.state, 'CAPTURING');

  const photoColors = [
    { r: 220, g: 50, b: 50 },
    { r: 50, g: 180, b: 80 },
    { r: 45, g: 100, b: 215 },
    { r: 235, g: 170, b: 40 },
  ];
  const form = new FormData();
  form.append('frameId', gridFrame.id);
  form.append('layout', '4-grid');
  form.append('filter', 'natural');
  for (let i = 0; i < 4; i += 1) {
    const buf = await makePngBuffer(photoColors[i]);
    form.append('photos', new Blob([buf], { type: 'image/png' }), `shot-${i + 1}.png`);
  }

  const completeRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/complete`, {
    method: 'POST',
    body: form,
  });
  assert.equal(completeRes.status, 200);
  const completeBody = await completeRes.json();
  assert.equal(completeBody.ok, true);
  assert.equal(completeBody.session.printCount, 2);
  assert.match(completeBody.session.qrDataUrl, /^data:image\/png;base64,/);
  assert.ok(completeBody.session.photoUrl);
  assert.ok(completeBody.session.gifUrl);

  const compositedDiskPath = path.join(tmpDataDir, 'sessions', sessionId, 'photo.png');
  assert.equal(fs.existsSync(compositedDiskPath), true);
  const compositedMeta = await sharp(compositedDiskPath).metadata();
  assert.equal(compositedMeta.width, CANVAS_WIDTH);
  assert.equal(compositedMeta.height, CANVAS_HEIGHT);
  assert.equal(compositedMeta.density, DPI);

  // 6. Dry-run print log recorded copies: 2
  const printLogPath = path.join(tmpDataDir, 'mock-print-log.json');
  assert.equal(fs.existsSync(printLogPath), true);
  const printLog1 = JSON.parse(fs.readFileSync(printLogPath, 'utf8'));
  assert.equal(printLog1.length, 1);
  assert.equal(printLog1[0].sessionId, sessionId);
  assert.equal(printLog1[0].copies, 2);

  // 7. Reprint increments print count and appends to mock print log
  const reprintRes = await fetch(`${baseUrl}/api/admin/reprint`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  });
  assert.equal(reprintRes.status, 200);
  const reprintBody = await reprintRes.json();
  assert.equal(reprintBody.session.printCount, 3);

  const printLog2 = JSON.parse(fs.readFileSync(printLogPath, 'utf8'));
  assert.equal(printLog2.length, 2);
  assert.equal(printLog2[1].copies, 1);

  // 8. Admin dashboard stats & gallery
  const dashRes = await fetch(`${baseUrl}/api/admin/dashboard`, {
    headers: authHeaders,
  });
  assert.equal(dashRes.status, 200);
  const dash = await dashRes.json();
  assert.equal(dash.today.sessionsCount, 1);
  assert.equal(dash.today.printsCount, 3);
  assert.ok(dash.sessions.some((s) => s.id === sessionId));

  // 9. Frame manager CRUD
  const customFrameBuf = await makeTransparentFrameBuffer();
  const frameForm = new FormData();
  frameForm.append('name', 'กรอบทดสอบสุดเท่');
  frameForm.append('layout', '4-grid');
  frameForm.append('file', new Blob([customFrameBuf], { type: 'image/png' }), 'custom.png');

  const createFrameRes = await fetch(`${baseUrl}/api/admin/frames`, {
    method: 'POST',
    headers: authHeaders,
    body: frameForm,
  });
  assert.equal(createFrameRes.status, 201);
  const { frame: createdFrame } = await createFrameRes.json();
  assert.equal(createdFrame.active, true);

  const patchFrameRes = await fetch(`${baseUrl}/api/admin/frames/${createdFrame.id}`, {
    method: 'PATCH',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ active: false }),
  });
  assert.equal(patchFrameRes.status, 200);
  const patchedBody = await patchFrameRes.json();
  assert.equal(patchedBody.frame.active, false);

  const activeFramesAfterPatch = await (await fetch(`${baseUrl}/api/frames?active=true`)).json();
  assert.equal(
    activeFramesAfterPatch.frames.some((f) => f.id === createdFrame.id),
    false,
    'Inactive frame should be excluded from ?active=true'
  );

  const deleteFrameRes = await fetch(`${baseUrl}/api/admin/frames/${createdFrame.id}`, {
    method: 'DELETE',
    headers: authHeaders,
  });
  assert.equal(deleteFrameRes.status, 200);

  // 10. Public session & downloads
  const publicRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/public`);
  assert.equal(publicRes.status, 200);
  const publicBody = await publicRes.json();
  assert.equal(publicBody.id, sessionId);

  const dlPhotoRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/download/photo`);
  assert.equal(dlPhotoRes.status, 200);
  assert.match(dlPhotoRes.headers.get('content-disposition') || '', /attachment/i);

  const dlGifRes = await fetch(`${baseUrl}/api/sessions/${sessionId}/download/gif`);
  assert.equal(dlGifRes.status, 200);
  assert.match(dlGifRes.headers.get('content-disposition') || '', /attachment/i);

  // 11. Admin reset returns to STANDBY and broadcasts FORCE_RESET
  const resetRes = await fetch(`${baseUrl}/api/admin/reset`, {
    method: 'POST',
    headers: authHeaders,
  });
  assert.equal(resetRes.status, 200);
  const resetBody = await resetRes.json();
  assert.equal(resetBody.state, 'STANDBY');

  const forceResetMsg = await wsClient.waitFor((m) => m.type === 'FORCE_RESET');
  assert.equal(forceResetMsg.payload.state, 'STANDBY');

  // 11b. Settings update broadcasts SETTINGS_UPDATED & updates theme / captureMode
  const patchSettingsRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PATCH',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme: 'zine', captureMode: '4-direct', autoLockSeconds: 30 }),
  });
  assert.equal(patchSettingsRes.status, 200);
  const patchSettingsBody = await patchSettingsRes.json();
  assert.equal(patchSettingsBody.settings.theme, 'zine');
  assert.equal(patchSettingsBody.settings.captureMode, '4-direct');

  const settingsWsMsg = await wsClient.waitFor(
    (m) => m.type === 'SETTINGS_UPDATED' && m.payload?.settings?.theme === 'zine'
  );
  assert.equal(settingsWsMsg.payload.settings.captureMode, '4-direct');

  // 12. HTML page checks & zero external CDN assets
  const pages = [
    { path: '/', expectedThai: 'พร้อมถ่าย' },
    { path: '/admin', expectedThai: 'ปลดล็อก' },
    { path: `/download/${sessionId}`, expectedThai: 'บันทึกรูปภาพ' },
  ];

  for (const page of pages) {
    const pageRes = await fetch(`${baseUrl}${page.path}`);
    assert.equal(pageRes.status, 200, `GET ${page.path} should return 200`);
    const html = await pageRes.text();
    assert.ok(
      html.includes(page.expectedThai),
      `GET ${page.path} should include "${page.expectedThai}"`
    );

    const { assets, externalUrls } = extractLocalAssets(html);
    assert.deepEqual(
      externalUrls,
      [],
      `GET ${page.path} must have zero external CDN URLs, found: ${externalUrls.join(', ')}`
    );
    assert.ok(assets.length > 0, `GET ${page.path} should reference local .css/.js assets`);

    for (const assetPath of assets) {
      const normalized = assetPath.startsWith('/') ? assetPath : `/${assetPath}`;
      const assetRes = await fetch(`${baseUrl}${normalized}`);
      assert.equal(assetRes.status, 200, `Asset ${normalized} referenced by ${page.path} failed`);
    }
  }
});
