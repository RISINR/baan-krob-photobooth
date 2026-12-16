const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const { createCompositorPool } = require('../src/compositorPool');
const { createAuthManager } = require('../src/authManager');
const { createConfigManager } = require('../src/config');

function makeTempDir(prefix = 'pb-p2-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('compositorPool executes A6, framed Live GIF, thumbnail, and PNG validation in a worker thread with error recovery', async (t) => {
  const { dir, cleanup } = makeTempDir('pb-worker-');
  const pool = createCompositorPool({ useWorker: true });
  t.after(async () => {
    await pool.dispose();
    cleanup();
  });

  assert.equal(pool.isWorkerActive(), false);

  const photoPaths = [];
  const colors = [
    { r: 220, g: 80, b: 80, alpha: 1 },
    { r: 80, g: 180, b: 120, alpha: 1 },
    { r: 80, g: 120, b: 220, alpha: 1 },
    { r: 220, g: 180, b: 60, alpha: 1 }
  ];
  for (let i = 0; i < 4; i += 1) {
    const p = path.join(dir, `shot-${i}.jpg`);
    await sharp({ create: { width: 320, height: 240, channels: 4, background: colors[i] } }).jpeg().toFile(p);
    photoPaths.push(p);
  }

  const outPhoto = path.join(dir, 'photo.png');
  const a6 = await pool.compositeA6({ photos: photoPaths, layoutId: '4-grid', filterId: 'natural', outputPath: outPhoto });
  assert.equal(pool.isWorkerActive(), true);
  assert.equal(fs.existsSync(outPhoto), true);
  assert.equal(a6.width, 1240);

  const clipBuf = await sharp({ create: { width: 160, height: 120, channels: 3, background: { r: 250, g: 150, b: 90 } } }).jpeg().toBuffer();
  const outGif = path.join(dir, 'anim.gif');
  const gif = await pool.generateFramedLiveGif({
    shotClips: [[clipBuf, clipBuf, clipBuf], [clipBuf, clipBuf, clipBuf], [clipBuf, clipBuf, clipBuf], [clipBuf, clipBuf, clipBuf]],
    photos: photoPaths,
    layoutId: '4-grid',
    filterId: 'natural',
    outputPath: outGif,
    width: 240,
    frameDelayMs: 75,
    holdDelayMs: 600
  });
  assert.equal(fs.existsSync(outGif), true);
  assert.equal(gif.frameCount, 3);

  const outThumb = path.join(dir, 'thumb.jpg');
  await pool.generateThumbnail({ inputPath: outPhoto, outputPath: outThumb, width: 200 });
  assert.equal(fs.existsSync(outThumb), true);

  const validPng = await sharp({ create: { width: 1240, height: 1748, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const check = await pool.validateFramePng(validPng, '4-grid');
  assert.equal(check.valid, true);
  assert.equal(check.transparentSlots, 4);

  // Rejection on invalid input does not break subsequent worker calls
  await assert.rejects(() => pool.compositeA6({ photos: [], layoutId: '4-grid', outputPath: outPhoto }));
  const badCheck = await pool.validateFramePng(Buffer.from('not-a-png'), '4-grid');
  assert.equal(badCheck.valid, false);
});

test('authManager handles login rate limit, logout, and revokeOthers cleanly', () => {
  const { dir, cleanup } = makeTempDir('pb-auth-');
  const cm = createConfigManager({ dataDir: dir, configPath: path.join(dir, 'config.json') });
  const auth = createAuthManager({ configManager: cm, dataDir: dir });

  for (let i = 0; i < 10; i += 1) {
    const r = auth.login('1.2.3.4', '0000');
    assert.equal(r.ok, false);
    assert.equal(r.status, 401);
  }
  const locked = auth.login('1.2.3.4', '1234');
  assert.equal(locked.ok, false);
  assert.equal(locked.status, 429);

  const ok1 = auth.login('5.6.7.8', '1234');
  const ok2 = auth.login('5.6.7.8', '1234');
  assert.equal(ok1.ok, true);
  assert.equal(ok2.ok, true);

  auth.revokeOthers(ok1.token);
  const req1 = { headers: { authorization: `Bearer ${ok1.token}` } };
  const req2 = { headers: { authorization: `Bearer ${ok2.token}` } };
  let pass1 = false;
  auth.requireAdmin(req1, {}, () => { pass1 = true; });
  assert.equal(pass1, true);

  let status2 = 0;
  auth.requireAdmin(req2, { status: (c) => ({ json: () => { status2 = c; } }) }, () => {});
  assert.equal(status2, 401);

  auth.logout(ok1.token);
  let statusAfter = 0;
  auth.requireAdmin(req1, { status: (c) => ({ json: () => { statusAfter = c; } }) }, () => {});
  assert.equal(statusAfter, 401);

  cleanup();
});
