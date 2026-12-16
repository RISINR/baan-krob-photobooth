const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WebSocket } = require('ws');

const { createApp } = require('../src/server');
const { STATES, createStateMachine } = require('../src/stateMachine');
const { buildWindowsPrintScript } = require('../src/printer');

function makeTempEnv(prefix = 'pb-v41-') {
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
      if (existing) return Promise.resolve(existing);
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

test('cameraDeviceId PATCH, public state sync, and persistence across restart', async (t) => {
  const env = makeTempEnv('pb-v41-camcfg-');
  let inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  let net = await inst.start(0);
  let baseUrl = `http://127.0.0.1:${net.port}`;

  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  const initialState = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(initialState.cameraDeviceId, '');

  const { body: { token } } = await login(baseUrl);
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  const adminWs = await connectWs(`ws://127.0.0.1:${net.port}/ws?role=admin&token=${encodeURIComponent(token)}`);
  t.after(() => { if (adminWs.ws.readyState === WebSocket.OPEN) adminWs.ws.terminate(); });

  const patchRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ cameraDeviceId: '  cam-hdmi-capture-1  ' }),
  });
  assert.equal(patchRes.status, 200);
  const patchBody = await patchRes.json();
  assert.equal(patchBody.settings.cameraDeviceId, 'cam-hdmi-capture-1');

  const wsMsg = await adminWs.waitFor((m) => m.type === 'SETTINGS_UPDATED' && m.payload?.settings?.cameraDeviceId === 'cam-hdmi-capture-1');
  assert.equal(wsMsg.payload.settings.cameraDeviceId, 'cam-hdmi-capture-1');

  const pubState = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(pubState.cameraDeviceId, 'cam-hdmi-capture-1');

  // Restart and confirm config persisted
  adminWs.ws.terminate();
  await inst.close();
  inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  net = await inst.start(0);
  baseUrl = `http://127.0.0.1:${net.port}`;

  const stateAfterRestart = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(stateAfterRestart.cameraDeviceId, 'cam-hdmi-capture-1');
});

test('KIOSK_CAMERAS WS relay, sanitization, dashboard payload, and GET /api/admin/cameras', async (t) => {
  const env = makeTempEnv('pb-v41-ws-cam-');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;

  const clients = [];
  t.after(async () => {
    for (const c of clients) if (c.ws.readyState === WebSocket.OPEN) c.ws.terminate();
    await inst.close();
    env.cleanup();
  });

  // Unauthenticated check
  assert.equal((await fetch(`${baseUrl}/api/admin/cameras`)).status, 401);

  const { body: { token } } = await login(baseUrl);
  const auth = { Authorization: `Bearer ${token}` };

  const adminWs = await connectWs(`ws://127.0.0.1:${net.port}/ws?role=admin&token=${encodeURIComponent(token)}`);
  const kioskWs = await connectWs(`ws://127.0.0.1:${net.port}/ws?role=kiosk`);
  clients.push(adminWs, kioskWs);

  // Send 25 items + invalid items; expect up to 20 valid unique deviceIds
  const rawCameras = [
    { deviceId: '', label: 'Empty ID' },
    null,
    { deviceId: '  ', label: 'Blank ID' },
    { deviceId: 'cam-1', label: '  Canon EOS 800D (HDMI)  ' },
    { deviceId: 'cam-1', label: 'Duplicate ID' },
    { deviceId: 'cam-2', label: '' },
  ];
  for (let i = 3; i <= 25; i += 1) {
    rawCameras.push({ deviceId: `cam-${i}`, label: `Camera ${i}` });
  }

  kioskWs.ws.send(JSON.stringify({ type: 'KIOSK_CAMERAS', payload: { cameras: rawCameras } }));

  const relayed = await adminWs.waitFor((m) => m.type === 'KIOSK_CAMERAS');
  assert.equal(relayed.payload.cameras.length, 20);
  assert.deepEqual(relayed.payload.cameras[0], { deviceId: 'cam-1', label: 'Canon EOS 800D (HDMI)' });
  assert.equal(relayed.payload.cameras[1].deviceId, 'cam-2');
  assert.ok(relayed.payload.cameras[1].label.length > 0);
  assert.equal(relayed.payload.cameras[19].deviceId, 'cam-20');

  const camRes = await fetch(`${baseUrl}/api/admin/cameras`, { headers: auth });
  assert.equal(camRes.status, 200);
  const camBody = await camRes.json();
  assert.equal(camBody.ok, true);
  assert.equal(camBody.cameras.length, 20);
  assert.equal(camBody.cameras[0].deviceId, 'cam-1');

  const dash = await (await fetch(`${baseUrl}/api/admin/dashboard`, { headers: auth })).json();
  assert.equal(dash.kioskCameras.length, 20);
  assert.equal(dash.kioskCameras[0].label, 'Canon EOS 800D (HDMI)');
});

test('startCapturing is idempotent in CAPTURING, resets idle timer, and works via HTTP', async (t) => {
  let idleCalls = 0;
  const sm = createStateMachine({ onIdleTimeout: () => { idleCalls += 1; } });
  const session = sm.unlock({ copies: 1, idleTimeoutSeconds: 0.25 });
  assert.equal(sm.getState(), STATES.UNLOCKED);

  sm.startCapturing(session.id);
  assert.equal(sm.getState(), STATES.CAPTURING);

  await new Promise((r) => setTimeout(r, 140));
  const second = sm.startCapturing(session.id);
  assert.equal(sm.getState(), STATES.CAPTURING);
  assert.equal(second.status, STATES.CAPTURING);
  assert.equal(second.id, session.id);

  // Wrong session ID still throws 403
  assert.throws(() => sm.startCapturing('bk-wrong-id'), { statusCode: 403 });

  // At 140 + 140 = 280ms total (>250ms original), idle timer was reset so still CAPTURING
  await new Promise((r) => setTimeout(r, 140));
  assert.equal(sm.getState(), STATES.CAPTURING);
  assert.equal(idleCalls, 0);
  sm.dispose();

  // Also verify HTTP /api/sessions/:id/capturing idempotency
  const env = makeTempEnv('pb-v41-sm-http-');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => { await inst.close(); env.cleanup(); });

  const { body: { token } } = await login(baseUrl);
  const unlock = await (await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ copies: 1 }),
  })).json();

  const r1 = await fetch(`${baseUrl}/api/sessions/${unlock.session.id}/capturing`, { method: 'POST' });
  assert.equal(r1.status, 200);
  assert.equal((await r1.json()).state, 'CAPTURING');

  const r2 = await fetch(`${baseUrl}/api/sessions/${unlock.session.id}/capturing`, { method: 'POST' });
  assert.equal(r2.status, 200);
  assert.equal((await r2.json()).state, 'CAPTURING');
});

test('buildWindowsPrintScript includes A6 paper matching priority order and escapes args', () => {
  const script = buildWindowsPrintScript({
    filePath: 'C:\\tmp\\photo.png',
    copies: 2,
    printerName: "Canon 'Selphy' CP1500",
  });

  assert.match(script, /\$doc\.PrinterSettings\.Copies = 2/);
  assert.match(script, /PrinterName = 'Canon ''Selphy'' CP1500'/);

  const idxNameA6 = script.indexOf("PaperName -match 'A6|105\\s*[x×]\\s*148'");
  const idxDims = script.indexOf('$_.Width -ge 395 -and $_.Width -le 430 -and $_.Height -ge 565 -and $_.Height -le 605');
  const idxFallback = script.indexOf("PaperName -match 'Postcard|Hagaki|4\\s*[x×]\\s*6'");

  assert.ok(idxNameA6 !== -1, 'should match A6 or 105x148 paper name');
  assert.ok(idxDims !== -1, 'should match A6 physical dimensions');
  assert.ok(idxFallback !== -1, 'should fallback to Postcard/Hagaki/4x6');
  assert.ok(idxNameA6 < idxDims && idxDims < idxFallback, 'paper matching must follow (a) -> (b) -> (c) priority');

  const defaultPrinterScript = buildWindowsPrintScript({ filePath: 'photo.png', copies: 1, printerName: '' });
  assert.equal(defaultPrinterScript.includes('PrinterSettings.PrinterName'), false);
});

test('persisted admin tokens survive restart, prune expired, and revoke on logout / PIN change', async (t) => {
  const env = makeTempEnv('pb-v41-tokens-');
  let inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  let net = await inst.start(0);
  let baseUrl = `http://127.0.0.1:${net.port}`;

  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  const auth1 = await login(baseUrl, '1234');
  const auth2 = await login(baseUrl, '1234');
  const auth3 = await login(baseUrl, '1234');
  const tok1 = auth1.body.token;
  const tok2 = auth2.body.token;
  const tok3 = auth3.body.token;

  const tokensFile = path.join(env.dataDir, 'admin-tokens.json');
  assert.equal(fs.existsSync(tokensFile), true);
  const persisted = JSON.parse(fs.readFileSync(tokensFile, 'utf8'));
  assert.ok(persisted[tok1] > Date.now() + 23 * 3600 * 1000);

  // Inject an expired token into admin-tokens.json and restart app
  persisted['expired-token-xyz'] = Date.now() - 5000;
  fs.writeFileSync(tokensFile, JSON.stringify(persisted, null, 2));

  await inst.close();
  inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  net = await inst.start(0);
  baseUrl = `http://127.0.0.1:${net.port}`;

  // Valid tokens survived restart; expired token was pruned
  assert.equal((await fetch(`${baseUrl}/api/admin/verify`, { headers: { Authorization: `Bearer ${tok1}` } })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/admin/verify`, { headers: { Authorization: 'Bearer expired-token-xyz' } })).status, 401);
  const afterPrune = JSON.parse(fs.readFileSync(tokensFile, 'utf8'));
  assert.equal('expired-token-xyz' in afterPrune, false);

  // Logout revokes only caller's token
  assert.equal((await fetch(`${baseUrl}/api/admin/logout`, { method: 'POST' })).status, 401);
  const logoutRes = await fetch(`${baseUrl}/api/admin/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tok2}` },
  });
  assert.equal(logoutRes.status, 200);
  assert.deepEqual(await logoutRes.json(), { ok: true });
  assert.equal((await fetch(`${baseUrl}/api/admin/verify`, { headers: { Authorization: `Bearer ${tok2}` } })).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/admin/verify`, { headers: { Authorization: `Bearer ${tok1}` } })).status, 200);

  // PIN change revokes tok3, keeps tok1, and persists across restart
  const pinRes = await fetch(`${baseUrl}/api/admin/pin`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tok1}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPin: '1234', newPin: '5678' }),
  });
  assert.equal(pinRes.status, 200);
  assert.equal((await fetch(`${baseUrl}/api/admin/verify`, { headers: { Authorization: `Bearer ${tok3}` } })).status, 401);

  await inst.close();
  inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  net = await inst.start(0);
  baseUrl = `http://127.0.0.1:${net.port}`;
  assert.equal((await fetch(`${baseUrl}/api/admin/verify`, { headers: { Authorization: `Bearer ${tok1}` } })).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/admin/verify`, { headers: { Authorization: `Bearer ${tok3}` } })).status, 401);

  // Runtime TTL expiry test
  await inst.close();
  const envTtl = makeTempEnv('pb-v41-ttl-');
  t.after(() => envTtl.cleanup());
  inst = createApp({ dataDir: envTtl.dataDir, configPath: envTtl.configPath, printMode: 'mock', adminTokenTtlMs: 80 });
  net = await inst.start(0);
  baseUrl = `http://127.0.0.1:${net.port}`;
  const shortAuth = await login(baseUrl, '1234');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal((await fetch(`${baseUrl}/api/admin/verify`, { headers: { Authorization: `Bearer ${shortAuth.body.token}` } })).status, 401);
});

test('GET /api/admin/sessions pagination and dashboard sessionsTotal', async (t) => {
  const env = makeTempEnv('pb-v41-sessions-');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;

  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  // Unauthenticated check
  assert.equal((await fetch(`${baseUrl}/api/admin/sessions`)).status, 401);

  // Seed 30 sessions directly via storage
  for (let i = 1; i <= 30; i += 1) {
    inst.storage.addSession({
      id: `bk-seed-${String(i).padStart(2, '0')}`,
      createdAt: new Date(Date.now() + i * 1000).toISOString(),
      completedAt: new Date(Date.now() + i * 1000).toISOString(),
      layout: '4-grid',
      filter: 'natural',
      copiesRequested: 1,
      printCount: 1,
      revenue: 100,
      cost: 15,
    });
  }

  const { body: { token } } = await login(baseUrl);
  const auth = { Authorization: `Bearer ${token}` };

  const dash = await (await fetch(`${baseUrl}/api/admin/dashboard`, { headers: auth })).json();
  assert.equal(dash.sessions.length, 30);
  assert.equal(dash.sessionsTotal, 30);

  // Default page (limit=24, offset=0)
  const p1 = await (await fetch(`${baseUrl}/api/admin/sessions`, { headers: auth })).json();
  assert.equal(p1.ok, true);
  assert.equal(p1.limit, 24);
  assert.equal(p1.offset, 0);
  assert.equal(p1.total, 30);
  assert.equal(p1.sessions.length, 24);
  assert.equal(p1.hasMore, true);
  assert.equal(p1.sessions[0].id, 'bk-seed-30');

  // Second page
  const p2 = await (await fetch(`${baseUrl}/api/admin/sessions?limit=24&offset=24`, { headers: auth })).json();
  assert.equal(p2.ok, true);
  assert.equal(p2.limit, 24);
  assert.equal(p2.offset, 24);
  assert.equal(p2.total, 30);
  assert.equal(p2.sessions.length, 6);
  assert.equal(p2.hasMore, false);
  assert.equal(p2.sessions[5].id, 'bk-seed-01');

  // Clamping edge cases
  const clampedLow = await (await fetch(`${baseUrl}/api/admin/sessions?limit=0&offset=-10`, { headers: auth })).json();
  assert.equal(clampedLow.limit, 1);
  assert.equal(clampedLow.offset, 0);
  assert.equal(clampedLow.sessions.length, 1);
  assert.equal(clampedLow.hasMore, true);

  const clampedHigh = await (await fetch(`${baseUrl}/api/admin/sessions?limit=500&offset=0`, { headers: auth })).json();
  assert.equal(clampedHigh.limit, 100);
  assert.equal(clampedHigh.sessions.length, 30);
  assert.equal(clampedHigh.hasMore, false);
});
