const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('path');
const sharp = require('sharp');

const { createApp } = require('../src/server');
const { createStorage } = require('../src/storage');
const { createConfigManager, saveConfig } = require('../src/config');
const { CANVAS_WIDTH, CANVAS_HEIGHT, DPI } = require('../src/layouts');

async function makePngBuffer(rgb = { r: 180, g: 60, b: 60 }, w = 320, h = 240) {
  return sharp({ create: { width: w, height: h, channels: 3, background: rgb } })
    .png()
    .toBuffer();
}

function makeTempEnv(prefix = 'photobooth-bugs-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    root,
    dataDir: path.join(root, 'data'),
    configPath: path.join(root, 'config.json'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

async function loginAdmin(baseUrl, pin = '1234') {
  const res = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
  const body = await res.json();
  return { status: res.status, body };
}

function buildPhotoForm(buffers, extra = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(extra)) {
    form.append(k, v);
  }
  buffers.forEach((buf, i) => {
    form.append('photos', new Blob([buf], { type: 'image/png' }), `shot-${i + 1}.png`);
  });
  return form;
}

test('Bug 1: abandoned session idleTimeoutSeconds auto-locks to STANDBY and heartbeat resets timer', async (t) => {
  const env = makeTempEnv('pb-bug1-');
  const inst = createApp({
    dataDir: env.dataDir,
    configPath: env.configPath,
    port: 0,
    printMode: 'mock',
    idleTimeoutSeconds: 0.35,
  });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  const { body: { token } } = await loginAdmin(baseUrl);
  const auth = { Authorization: `Bearer ${token}` };

  const unlockRes = await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ copies: 1 }),
  });
  const { session } = await unlockRes.json();

  await new Promise((r) => setTimeout(r, 180));
  const hbRes = await fetch(`${baseUrl}/api/sessions/${session.id}/heartbeat`, { method: 'POST' });
  assert.equal(hbRes.status, 200);
  assert.equal((await hbRes.json()).ok, true);

  await new Promise((r) => setTimeout(r, 220));
  const stateMid = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(stateMid.state, 'UNLOCKED', 'heartbeat should have extended idle timer');

  await new Promise((r) => setTimeout(r, 260));
  const stateAfter = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(stateAfter.state, 'STANDBY', 'abandoned session should auto-lock to STANDBY');
});

test('Bug 2: printer failure returns 200 with QR & failed job + retry works; compositor error aborts to UNLOCKED', async (t) => {
  const env = makeTempEnv('pb-bug2-');
  let shouldFailPrint = true;
  const fakePrinter = {
    async listPrinters() {
      return [{ name: 'MockPrinterA6', isDefault: true, status: 'Normal' }];
    },
    async printImage({ copies, printMode }) {
      if (shouldFailPrint) throw new Error('Simulated printer offline');
      return { printed: true, mode: printMode, copies, simulated: false };
    },
  };

  const inst = createApp({
    dataDir: env.dataDir,
    configPath: env.configPath,
    port: 0,
    printMode: 'live',
    printer: fakePrinter,
  });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  const { body: { token } } = await loginAdmin(baseUrl);
  const auth = { Authorization: `Bearer ${token}` };

  // Unlock session 1
  const s1 = (await (await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ copies: 1 }),
  })).json()).session;

  // Part 2b: send corrupt image buffers so compositor fails -> must abortProcessing back to UNLOCKED
  const corruptForm = buildPhotoForm([
    Buffer.from('bad1'),
    Buffer.from('bad2'),
    Buffer.from('bad3'),
    Buffer.from('bad4'),
  ]);
  const badCompRes = await fetch(`${baseUrl}/api/sessions/${s1.id}/complete`, {
    method: 'POST',
    body: corruptForm,
  });
  assert.equal(badCompRes.status, 500);
  const stateAfterAbort = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(stateAfterAbort.state, 'UNLOCKED', 'compositor failure should roll back to UNLOCKED');

  // Part 2a: valid photos with failing printer -> returns 200 + QR + failed job -> retry succeeds
  const png = await makePngBuffer();
  const goodRes = await fetch(`${baseUrl}/api/sessions/${s1.id}/complete`, {
    method: 'POST',
    body: buildPhotoForm([png, png, png, png], { layout: '4-grid', filter: 'natural' }),
  });
  assert.equal(goodRes.status, 200);
  const goodBody = await goodRes.json();
  assert.equal(goodBody.ok, true);
  assert.match(goodBody.session.qrDataUrl, /^data:image\/png;base64,/);
  assert.equal(goodBody.printResult.printed, false);
  assert.equal(goodBody.printResult.failed, true);

  const jobsRes = await fetch(`${baseUrl}/api/admin/print-jobs`, { headers: auth });
  assert.equal(jobsRes.status, 200);
  const jobsBody = await jobsRes.json();
  assert.equal(jobsBody.jobs.length, 1);
  assert.equal(jobsBody.jobs[0].status, 'failed');
  const failedJobId = jobsBody.jobs[0].id;

  // Printer recovers -> retry succeeds
  shouldFailPrint = false;
  const retryRes = await fetch(`${baseUrl}/api/admin/print-jobs/${failedJobId}/retry`, {
    method: 'POST',
    headers: auth,
  });
  assert.equal(retryRes.status, 200);
  const retryBody = await retryRes.json();
  assert.equal(retryBody.ok, true);
  assert.equal(retryBody.job.status, 'sent');
});

test('Bug 3 & 10b: corrupted db.json and config.json create backups and recover to defaults', (t) => {
  const env = makeTempEnv('pb-bug3-');
  t.after(() => env.cleanup());

  fs.mkdirSync(env.dataDir, { recursive: true });
  fs.writeFileSync(path.join(env.dataDir, 'db.json'), '{not valid json!!!', 'utf8');
  fs.writeFileSync(env.configPath, '{{{corrupt-config', 'utf8');

  const cfgMgr = createConfigManager({ configPath: env.configPath, dataDir: env.dataDir });
  assert.equal(cfgMgr.get().adminPin, '1234');
  assert.equal(cfgMgr.get().theme, 'darkroom');
  const rootFiles = fs.readdirSync(env.root);
  assert.ok(
    rootFiles.some((f) => /^config\.corrupt\.\d+\.json$/.test(f)),
    'Expected config.corrupt.*.json backup'
  );

  const storage = createStorage({
    dataDir: env.dataDir,
    starterFramesDir: path.resolve(__dirname, '..', 'data', 'frames'),
  });
  assert.ok(storage.getFrames().length >= 3);
  const dataFiles = fs.readdirSync(env.dataDir);
  assert.ok(
    dataFiles.some((f) => /^db\.corrupt\.\d+\.json$/.test(f)),
    'Expected db.corrupt.*.json backup'
  );
});

test('Bug 4: concurrent writeJsonAtomic / saveConfig calls succeed without EPERM/ENOENT', async (t) => {
  const env = makeTempEnv('pb-bug4-');
  t.after(() => env.cleanup());

  const cfgMgr = createConfigManager({ configPath: env.configPath, dataDir: env.dataDir });
  const baseCfg = cfgMgr.get();

  await Promise.all(
    Array.from({ length: 15 }, (_, i) =>
      Promise.resolve().then(() => {
        saveConfig(env.configPath, { ...baseCfg, autoLockSeconds: 15 + i });
      })
    )
  );

  const parsed = JSON.parse(fs.readFileSync(env.configPath, 'utf8'));
  assert.ok(parsed.autoLockSeconds >= 15 && parsed.autoLockSeconds <= 29);
  const leftoverTmp = fs.readdirSync(env.root).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftoverTmp, []);
});

test('Bug 5: GET /api/admin/printers and POST /api/admin/printers/test calibration sheet', async (t) => {
  const env = makeTempEnv('pb-bug5-');
  const inst = createApp({
    dataDir: env.dataDir,
    configPath: env.configPath,
    port: 0,
    printMode: 'mock',
    printer: {
      async listPrinters() {
        return [{ name: 'TestPrinter', isDefault: true, status: 'Ready' }];
      },
      async printImage({ copies, printMode }) {
        return { printed: true, mode: printMode, copies, simulated: true };
      },
    },
  });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  const { body: { token } } = await loginAdmin(baseUrl);
  const auth = { Authorization: `Bearer ${token}` };

  const listRes = await fetch(`${baseUrl}/api/admin/printers`, { headers: auth });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.ok, true);
  assert.ok(Array.isArray(listBody.printers));
  assert.equal(listBody.printers[0].name, 'TestPrinter');

  const testPrintRes = await fetch(`${baseUrl}/api/admin/printers/test`, {
    method: 'POST',
    headers: auth,
  });
  assert.equal(testPrintRes.status, 200);
  const testPrintBody = await testPrintRes.json();
  assert.equal(testPrintBody.ok, true);
  assert.equal(testPrintBody.job.type, 'calibration');

  const calPath = path.join(env.dataDir, 'calibration-test.png');
  assert.equal(fs.existsSync(calPath), true);
  const meta = await sharp(calPath).metadata();
  assert.equal(meta.width, CANVAS_WIDTH);
  assert.equal(meta.height, CANVAS_HEIGHT);
  assert.equal(meta.density, DPI);
});

test('Bug 6, 7, 8, 9, 10a: frame validation, duplicate complete 409, path traversal, bad multer upload, login 429', async (t) => {
  const env = makeTempEnv('pb-bug6to10-');
  const inst = createApp({
    dataDir: env.dataDir,
    configPath: env.configPath,
    port: 0,
    printMode: 'mock',
  });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  const { body: { token } } = await loginAdmin(baseUrl);
  const auth = { Authorization: `Bearer ${token}` };

  // Bug 6: Opaque PNG -> 201 with warning; non-PNG -> 400
  const opaquePng = await sharp({
    create: { width: CANVAS_WIDTH, height: CANVAS_HEIGHT, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
  }).png().toBuffer();
  const opaqueForm = new FormData();
  opaqueForm.append('name', 'กรอบทึบ');
  opaqueForm.append('layout', '4-grid');
  opaqueForm.append('file', new Blob([opaquePng], { type: 'image/png' }), 'opaque.png');
  const opaqueRes = await fetch(`${baseUrl}/api/admin/frames`, {
    method: 'POST',
    headers: auth,
    body: opaqueForm,
  });
  assert.equal(opaqueRes.status, 201);
  const opaqueBody = await opaqueRes.json();
  assert.ok(opaqueBody.warning && opaqueBody.warning.length > 0, 'Expected opaque warning');

  const badFrameForm = new FormData();
  badFrameForm.append('name', 'ไม่ใช่PNG');
  badFrameForm.append('layout', '4-grid');
  badFrameForm.append('file', new Blob([Buffer.from('not-a-png')], { type: 'image/png' }), 'bad.png');
  const badFrameRes = await fetch(`${baseUrl}/api/admin/frames`, {
    method: 'POST',
    headers: auth,
    body: badFrameForm,
  });
  assert.equal(badFrameRes.status, 400);

  // Unlock for Bug 9 & Bug 7
  const s = (await (await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ copies: 1 }),
  })).json()).session;

  // Bug 9: <4 photos, >4 photos, wrong field name -> clean 400 without wedging state
  const png = await makePngBuffer();
  const twoPhotosRes = await fetch(`${baseUrl}/api/sessions/${s.id}/complete`, {
    method: 'POST',
    body: buildPhotoForm([png, png]),
  });
  assert.equal(twoPhotosRes.status, 400);

  const fiveForm = buildPhotoForm([png, png, png, png, png]);
  const fivePhotosRes = await fetch(`${baseUrl}/api/sessions/${s.id}/complete`, {
    method: 'POST',
    body: fiveForm,
  });
  assert.equal(fivePhotosRes.status, 400);

  const wrongFieldForm = new FormData();
  wrongFieldForm.append('wrongField', new Blob([png], { type: 'image/png' }), 'a.png');
  const wrongFieldRes = await fetch(`${baseUrl}/api/sessions/${s.id}/complete`, {
    method: 'POST',
    body: wrongFieldForm,
  });
  assert.equal(wrongFieldRes.status, 400);

  // Confirm booth is still UNLOCKED
  assert.equal((await (await fetch(`${baseUrl}/api/state`)).json()).state, 'UNLOCKED');

  // Bug 7: concurrent duplicate complete requests -> one 200, one 409
  const [dupA, dupB] = await Promise.all([
    fetch(`${baseUrl}/api/sessions/${s.id}/complete`, {
      method: 'POST',
      body: buildPhotoForm([png, png, png, png], { layout: '4-grid', filter: 'natural' }),
    }),
    fetch(`${baseUrl}/api/sessions/${s.id}/complete`, {
      method: 'POST',
      body: buildPhotoForm([png, png, png, png], { layout: '4-grid', filter: 'natural' }),
    }),
  ]);
  const statuses = [dupA.status, dupB.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409], `Expected [200, 409], got ${statuses.join(',')}`);

  // Bug 8: path traversal attempts rejected cleanly
  const trav1 = await fetch(`${baseUrl}/media/frames/..%2F..%2Fconfig.json`);
  assert.ok(trav1.status === 400 || trav1.status === 404);
  const trav2 = await fetch(`${baseUrl}/media/sessions/..%2F../package.json`);
  assert.ok(trav2.status === 400 || trav2.status === 404);
  const trav3 = await fetch(`${baseUrl}/api/sessions/${s.id}/download/..`);
  assert.ok(trav3.status === 400 || trav3.status === 404);

  // Bug 10a: >10 failed admin logins in 60s -> 429
  for (let i = 0; i < 10; i += 1) {
    const bad = await loginAdmin(baseUrl, '0000');
    assert.equal(bad.status, 401);
  }
  const lockedOut = await loginAdmin(baseUrl, '0000');
  assert.equal(lockedOut.status, 429);
});
