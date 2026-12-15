const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const { createApp } = require('../src/server');
const { createStorage, STARTER_FRAME_SPECS } = require('../src/storage');
const { compositeA6, generateFramedLiveGif, buildDateStampSvg } = require('../src/compositor');
const { CANVAS_WIDTH, CANVAS_HEIGHT, DPI, LAYOUTS } = require('../src/layouts');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const FRAMES_DIR = path.join(PROJECT_ROOT, 'data', 'frames');

function makeTempEnv(prefix = 'pb-v50-') {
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

async function makePng(bg = { r: 210, g: 80, b: 60 }, width = 320, height = 240) {
  return sharp({ create: { width, height, channels: 3, background: bg } }).png().toBuffer();
}

test('all 12 starter frames exist at 1240x1748 RGBA with transparent slot centers and storage v5 migration', async (t) => {
  assert.equal(STARTER_FRAME_SPECS.length, 12);

  for (const spec of STARTER_FRAME_SPECS) {
    const fp = path.join(FRAMES_DIR, spec.filename);
    assert.equal(fs.existsSync(fp), true, `Missing starter frame: ${spec.filename}`);
    const meta = await sharp(fp).metadata();
    assert.equal(meta.width, CANVAS_WIDTH, `${spec.filename} width`);
    assert.equal(meta.height, CANVAS_HEIGHT, `${spec.filename} height`);
    assert.equal(meta.hasAlpha, true, `${spec.filename} hasAlpha`);

    const layout = LAYOUTS[spec.layout];
    assert.ok(layout, `Unknown layout ${spec.layout}`);
    const { data } = await sharp(fp).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    for (let i = 0; i < layout.slots.length; i += 1) {
      const s = layout.slots[i];
      const cx = Math.floor(s.x + s.width / 2);
      const cy = Math.floor(s.y + s.height / 2);
      const alpha = data[(cy * CANVAS_WIDTH + cx) * 4 + 3];
      assert.equal(alpha, 0, `${spec.filename} slot ${i} center (${cx},${cy}) alpha should be 0`);
    }
  }

  // Legacy db.json with only 3 v4 frames and no starterSeedVersion merges missing 9 frames once
  const env = makeTempEnv('pb-v50-seed-');
  t.after(() => env.cleanup());
  fs.mkdirSync(path.join(env.dataDir, 'frames'), { recursive: true });
  const legacyFrames = STARTER_FRAME_SPECS.slice(0, 3).map((s) => ({
    ...s,
    url: `/media/frames/${s.filename}`,
    active: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  }));
  fs.writeFileSync(path.join(env.dataDir, 'db.json'), JSON.stringify({ frames: legacyFrames }));

  const storage = createStorage({ dataDir: env.dataDir, starterFramesDir: FRAMES_DIR });
  assert.equal(storage.getFrames().length, 12);
  const persisted = JSON.parse(fs.readFileSync(path.join(env.dataDir, 'db.json'), 'utf8'));
  assert.equal(persisted.starterSeedVersion, 5);
});

test('compositeA6 renders 1-poster, 2-grid, and 6-grid with starter frames at 1240x1748 300 DPI', async (t) => {
  const env = makeTempEnv('pb-v50-comp-');
  t.after(() => env.cleanup());

  const palette = [
    { r: 220, g: 50, b: 60 },
    { r: 45, g: 110, b: 220 },
    { r: 40, g: 170, b: 95 },
    { r: 230, g: 155, b: 35 },
    { r: 165, g: 70, b: 205 },
    { r: 30, g: 175, b: 185 },
  ];
  const photos = await Promise.all(palette.map((c) => makePng(c)));

  const cases = [
    { layoutId: '1-poster', count: 1, frameFile: 'gallery-magazine-poster.png' },
    { layoutId: '2-grid', count: 2, frameFile: 'duo-postcard-2grid.png' },
    { layoutId: '6-grid', count: 6, frameFile: 'street-collage-6grid.png' },
  ];

  for (const c of cases) {
    const outPath = path.join(env.root, `${c.layoutId}.png`);
    const res = await compositeA6({
      photos: photos.slice(0, c.count),
      layoutId: c.layoutId,
      filterId: 'natural',
      stampDate: true,
      framePath: path.join(FRAMES_DIR, c.frameFile),
      outputPath: outPath,
    });
    assert.equal(res.width, CANVAS_WIDTH);
    assert.equal(res.height, CANVAS_HEIGHT);
    assert.equal(res.dpi, DPI);

    const meta = await sharp(outPath).metadata();
    assert.equal(meta.width, CANVAS_WIDTH);
    assert.equal(meta.height, CANVAS_HEIGHT);
    assert.equal(meta.density, DPI);

    // Date stamp SVG builds cleanly for every layout
    const svg = buildDateStampSvg(c.layoutId).toString('utf8');
    assert.match(svg, /1140/);
  }
});

test('generateFramedLiveGif outputs valid GIF89a with portrait A6 dimensions and frame count', async (t) => {
  const env = makeTempEnv('pb-v50-livegif-');
  t.after(() => env.cleanup());

  const shotClips = [
    [
      await makePng({ r: 210, g: 40, b: 40 }, 240, 180),
      await makePng({ r: 220, g: 110, b: 40 }, 240, 180),
      await makePng({ r: 230, g: 190, b: 40 }, 240, 180),
      await makePng({ r: 60, g: 180, b: 90 }, 240, 180),
    ],
    [
      await makePng({ r: 40, g: 80, b: 210 }, 240, 180),
      await makePng({ r: 90, g: 60, b: 220 }, 240, 180),
      await makePng({ r: 160, g: 60, b: 210 }, 240, 180),
      await makePng({ r: 210, g: 60, b: 150 }, 240, 180),
    ],
  ];
  const photos = [shotClips[0][3], shotClips[1][3]];
  const outGif = path.join(env.root, 'live.gif');

  const res = await generateFramedLiveGif({
    shotClips,
    photos,
    layoutId: '2-grid',
    filterId: 'natural',
    stampDate: true,
    framePath: path.join(FRAMES_DIR, 'duo-postcard-2grid.png'),
    outputPath: outGif,
    width: 400,
    frameDelayMs: 220,
    holdDelayMs: 850,
  });

  const expectedH = Math.round(400 * (CANVAS_HEIGHT / CANVAS_WIDTH));
  assert.equal(res.width, 400);
  assert.equal(res.height, expectedH);
  assert.equal(res.frameCount, 4);
  assert.equal(fs.existsSync(outGif), true);

  const raw = fs.readFileSync(outGif);
  assert.equal(raw.subarray(0, 6).toString('ascii'), 'GIF89a');

  const gifMeta = await sharp(outGif, { animated: true }).metadata();
  assert.equal(gifMeta.width, 400);
  assert.equal(gifMeta.pageHeight, expectedH);
  assert.equal(gifMeta.pages, 4);
});

test('generateFramedLiveGif handles 18 clip frames smoothly with shared palette and portrait A6 ratio', async (t) => {
  const env = makeTempEnv('pb-v50-livegif18-');
  t.after(() => env.cleanup());

  const clipFramesA = await Promise.all(
    Array.from({ length: 18 }, (_, i) =>
      makePng({ r: 40 + i * 10, g: 120 + (i % 5) * 20, b: 220 - i * 8 }, 240, 180)
    )
  );
  const clipFramesB = await Promise.all(
    Array.from({ length: 18 }, (_, i) =>
      makePng({ r: 220 - i * 8, g: 70 + i * 7, b: 90 + (i % 4) * 30 }, 240, 180)
    )
  );
  const outGif = path.join(env.root, 'live-18.gif');

  const res = await generateFramedLiveGif({
    shotClips: [clipFramesA, clipFramesB],
    photos: [clipFramesA[17], clipFramesB[17]],
    layoutId: '2-grid',
    filterId: 'natural',
    stampDate: true,
    framePath: path.join(FRAMES_DIR, 'duo-postcard-2grid.png'),
    outputPath: outGif,
    width: 320,
  });

  const expectedH = Math.round(320 * (CANVAS_HEIGHT / CANVAS_WIDTH));
  assert.equal(res.width, 320);
  assert.equal(res.height, expectedH);
  assert.equal(res.frameCount, 18);
  assert.equal(fs.existsSync(outGif), true);

  const raw = fs.readFileSync(outGif);
  assert.equal(raw.subarray(0, 6).toString('ascii'), 'GIF89a');

  const gifMeta = await sharp(outGif, { animated: true }).metadata();
  assert.equal(gifMeta.width, 320);
  assert.equal(gifMeta.pageHeight, expectedH);
  assert.equal(gifMeta.pages, 18);
  assert.equal(gifMeta.delay[17], 900);
});

test('POST /api/sessions/:id/complete supports 1-poster, 2-grid, and 6-grid with clips + raw1..raw6 downloads', async (t) => {
  const env = makeTempEnv('pb-v50-api-');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;

  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  const { body: { token } } = await login(baseUrl);
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  const layoutsBody = await (await fetch(`${baseUrl}/api/layouts`)).json();
  assert.equal(layoutsBody.layouts['1-poster'].photoCount, 1);
  assert.equal(layoutsBody.layouts['2-grid'].photoCount, 2);
  assert.equal(layoutsBody.layouts['4-grid'].photoCount, 4);
  assert.equal(layoutsBody.layouts['dual-strip'].photoCount, 4);
  assert.equal(layoutsBody.layouts['6-grid'].photoCount, 6);

  // 1-poster (1 photo)
  const s1 = (await (await fetch(`${baseUrl}/api/admin/unlock`, { method: 'POST', headers: auth, body: JSON.stringify({ copies: 0 }) })).json()).session;
  const f1 = new FormData();
  f1.append('layout', '1-poster');
  f1.append('frameId', 'starter-gallery-magazine-poster');
  f1.append('photos', new Blob([await makePng({ r: 200, g: 50, b: 60 })], { type: 'image/png' }), 'shot-1.png');
  const r1 = await fetch(`${baseUrl}/api/sessions/${s1.id}/complete`, { method: 'POST', body: f1 });
  assert.equal(r1.status, 200);
  const b1 = await r1.json();
  assert.equal(b1.session.rawFilenames.length, 1);
  assert.equal((await fetch(`${baseUrl}/api/sessions/${s1.id}/download/raw1`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/sessions/${s1.id}/download/raw2`)).status, 404);
  await fetch(`${baseUrl}/api/sessions/${s1.id}/finish`, { method: 'POST' });

  // 2-grid (2 photos)
  const s2 = (await (await fetch(`${baseUrl}/api/admin/unlock`, { method: 'POST', headers: auth, body: JSON.stringify({ copies: 0 }) })).json()).session;
  const f2 = new FormData();
  f2.append('layout', '2-grid');
  f2.append('frameId', 'starter-duo-postcard-2grid');
  f2.append('photos', new Blob([await makePng({ r: 40, g: 120, b: 220 })], { type: 'image/png' }), 'shot-1.png');
  f2.append('photos', new Blob([await makePng({ r: 40, g: 180, b: 110 })], { type: 'image/png' }), 'shot-2.png');
  const r2 = await fetch(`${baseUrl}/api/sessions/${s2.id}/complete`, { method: 'POST', body: f2 });
  assert.equal(r2.status, 200);
  const b2 = await r2.json();
  assert.equal(b2.session.rawFilenames.length, 2);
  assert.equal((await fetch(`${baseUrl}/api/sessions/${s2.id}/download/raw1`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/sessions/${s2.id}/download/raw2`)).status, 200);
  await fetch(`${baseUrl}/api/sessions/${s2.id}/finish`, { method: 'POST' });

  // 6-grid (6 photos + 3 clip frames per shot = 18 clip files)
  const s6 = (await (await fetch(`${baseUrl}/api/admin/unlock`, { method: 'POST', headers: auth, body: JSON.stringify({ copies: 1 }) })).json()).session;
  const f6 = new FormData();
  f6.append('layout', '6-grid');
  f6.append('frameId', 'starter-street-collage-6grid');
  f6.append('filter', 'soft-glow');
  const clipCounts = [];
  for (let i = 0; i < 6; i += 1) {
    const shotBuf = await makePng({ r: 40 + i * 35, g: 90, b: 220 - i * 25 });
    f6.append('photos', new Blob([shotBuf], { type: 'image/png' }), `shot-${i + 1}.png`);
    for (let t = 0; t < 3; t += 1) {
      const clipBuf = await makePng({ r: 50 + t * 50, g: 60 + i * 25, b: 180 }, 160, 120);
      f6.append('clips', new Blob([clipBuf], { type: 'image/png' }), `clip-${i + 1}-${t + 1}.png`);
    }
    clipCounts.push(3);
  }
  f6.append('clipCounts', JSON.stringify(clipCounts));

  const r6 = await fetch(`${baseUrl}/api/sessions/${s6.id}/complete`, { method: 'POST', body: f6 });
  assert.equal(r6.status, 200);
  const b6 = await r6.json();
  assert.equal(b6.session.rawFilenames.length, 6);
  assert.equal(b6.session.layout, '6-grid');

  for (let i = 1; i <= 6; i += 1) {
    const dl = await fetch(`${baseUrl}/api/sessions/${s6.id}/download/raw${i}`);
    assert.equal(dl.status, 200, `raw${i} download should succeed`);
  }

  const gifDiskPath = path.join(env.dataDir, 'sessions', s6.id, 'animation.gif');
  assert.equal(fs.existsSync(gifDiskPath), true);
  assert.equal(fs.readFileSync(gifDiskPath).subarray(0, 6).toString('ascii'), 'GIF89a');
  const gifMeta = await sharp(gifDiskPath, { animated: true }).metadata();
  assert.equal(gifMeta.width, 400);
  assert.equal(gifMeta.pageHeight, Math.round(400 * (CANVAS_HEIGHT / CANVAS_WIDTH)));
  assert.equal(gifMeta.pages, 3);
});

test('v5 config keys validation, bounds, 800-char boothRulesText cap, and public state sync', async (t) => {
  const env = makeTempEnv('pb-v50-cfg-');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;

  t.after(async () => {
    await inst.close();
    env.cleanup();
  });

  const pubInit = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(pubInit.boothRulesText, '');
  assert.equal(pubInit.rulesTimeoutSeconds, 20);
  assert.equal(pubInit.captureReadySeconds, 30);
  assert.equal(pubInit.studioPickSeconds, 60);
  assert.equal(pubInit.studioDecorateSeconds, 60);

  const { body: { token } } = await login(baseUrl);
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // Invalid bounds rejected
  for (const bad of [
    { rulesTimeoutSeconds: 4 },
    { rulesTimeoutSeconds: 121 },
    { captureReadySeconds: 9 },
    { studioPickSeconds: 301 },
    { studioDecorateSeconds: 14 },
  ]) {
    const badRes = await fetch(`${baseUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: auth,
      body: JSON.stringify(bad),
    });
    assert.equal(badRes.status, 400, `Expected 400 for ${JSON.stringify(bad)}`);
  }

  // Valid PATCH updates & trims/caps boothRulesText
  const longRules = `  Rule 1\nRule 2 ${'x'.repeat(900)}  `;
  const okRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({
      boothRulesText: longRules,
      rulesTimeoutSeconds: 35,
      captureReadySeconds: 45,
      studioPickSeconds: 90,
      studioDecorateSeconds: 75,
    }),
  });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.settings.boothRulesText.length, 800);
  assert.ok(okBody.settings.boothRulesText.startsWith('Rule 1\nRule 2'));
  assert.equal(okBody.settings.rulesTimeoutSeconds, 35);
  assert.equal(okBody.settings.captureReadySeconds, 45);
  assert.equal(okBody.settings.studioPickSeconds, 90);
  assert.equal(okBody.settings.studioDecorateSeconds, 75);

  const pubAfter = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(pubAfter.boothRulesText, okBody.settings.boothRulesText);
  assert.equal(pubAfter.rulesTimeoutSeconds, 35);
  assert.equal(pubAfter.captureReadySeconds, 45);
  assert.equal(pubAfter.studioPickSeconds, 90);
  assert.equal(pubAfter.studioDecorateSeconds, 75);
});
