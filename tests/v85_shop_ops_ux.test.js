const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const { createApp } = require('../src/server');
const { createStateMachine, STATES } = require('../src/stateMachine');
const { createStorage } = require('../src/storage');
const { crc32, buildZipBuffer } = require('../src/zipBuilder');
const { createRotatingSnapshot, buildBackupZip } = require('../src/backup');

function makeTempEnv(prefix = 'pb-v85-') {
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

test('v8.5 zipBuilder builds valid PKZIP archive with CRC32 and EOCD signatures', () => {
  const a = Buffer.from('hello photobooth');
  const b = Buffer.from([1, 2, 3, 4, 5]);
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);

  const zip = buildZipBuffer([
    { name: 'hello.txt', data: a },
    { name: 'sub/bin.dat', data: b },
  ]);
  assert.equal(zip.readUInt32LE(0), 0x04034b50, 'Local file header signature');
  const eocdOffset = zip.length - 22;
  assert.equal(zip.readUInt32LE(eocdOffset), 0x06054b50, 'EOCD signature');
  assert.equal(zip.readUInt16LE(eocdOffset + 8), 2, 'Total entries = 2');
  assert.ok(zip.includes(Buffer.from('hello.txt')));
  assert.ok(zip.includes(Buffer.from('sub/bin.dat')));
});

test('v8.5 stateMachine.extendResult adds +30s capped at 180s and /extend enforces featureResultExtend toggle', async (t) => {
  const sm = createStateMachine();
  const sess = sm.unlock({ copies: 1 });
  sm.startCapturing(sess.id);
  sm.startProcessing(sess.id);
  sm.finishResult(sess.id, 45, sess);
  assert.equal(sm.getState(), STATES.RESULT);

  const r1 = sm.extendResult(sess.id, 30, 180);
  assert.ok(r1.remainingSeconds >= 73 && r1.remainingSeconds <= 76);

  // Cap check at 180s
  for (let i = 0; i < 6; i += 1) sm.extendResult(sess.id, 30, 180);
  assert.ok(sm.remainingSeconds() <= 180);
  sm.dispose();

  const env = makeTempEnv('pb-v85-ext-');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock', useWorker: false, disableAutoBackup: true });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => { await inst.close(); env.cleanup(); });

  const { body: { token } } = await login(baseUrl, '1234');
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const s = inst.storage.addSession({ id: 'bk-ext-1', createdAt: new Date().toISOString(), layout: '1-poster', printCount: 1, revenue: 100 });
  inst.stateMachine.unlock({ copies: 1 });
  inst.stateMachine.startCapturing(inst.stateMachine.getSnapshot().activeSession.id);
  inst.stateMachine.startProcessing(inst.stateMachine.getSnapshot().activeSession.id);
  inst.stateMachine.finishResult(inst.stateMachine.getSnapshot().activeSession.id, 40, s);

  const extOk = await fetch(`${baseUrl}/api/sessions/${s.id}/extend`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seconds: 30 }) });
  assert.equal(extOk.status, 200);
  const extBody = await extOk.json();
  assert.equal(extBody.ok, true);
  assert.ok(extBody.remainingSeconds >= 68);

  // Disable featureResultExtend -> 403
  await fetch(`${baseUrl}/api/admin/settings`, { method: 'PATCH', headers: auth, body: JSON.stringify({ featureResultExtend: false }) });
  const extOff = await fetch(`${baseUrl}/api/sessions/${s.id}/extend`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seconds: 30 }) });
  assert.equal(extOff.status, 403);
});

test('v8.5 storage.reorderFrames, /frames/reorder, /sessions search & pay filter, /download/zip, and Social CTA', async (t) => {
  const env = makeTempEnv('pb-v85-ops-');
  const starterDir = path.resolve(__dirname, '..', 'data', 'frames');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, starterFramesDir: starterDir, printMode: 'mock', useWorker: false, disableAutoBackup: true });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => { await inst.close(); env.cleanup(); });

  const { body: { token } } = await login(baseUrl, '1234');
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // Reorder frames -> last frame moved to front
  const frames = inst.storage.getFrames();
  assert.ok(frames.length >= 3);
  const rotated = [frames[frames.length - 1].id, ...frames.slice(0, frames.length - 1).map((f) => f.id)];
  const reRes = await fetch(`${baseUrl}/api/admin/frames/reorder`, { method: 'POST', headers: auth, body: JSON.stringify({ ids: rotated }) });
  assert.equal(reRes.status, 200);
  const reBody = await reRes.json();
  assert.equal(reBody.frames[0].id, frames[frames.length - 1].id);

  // Social CTA persistence & /api/sessions/:id/public
  await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ socialHandle: 'IG: @baankrob', socialHashtag: '#BaanKrobV85' }),
  });

  // Unlock & complete a session
  const unlock = await (await fetch(`${baseUrl}/api/admin/unlock`, { method: 'POST', headers: auth, body: JSON.stringify({ copies: 1, paymentMethod: 'transfer' }) })).json();
  const shot = await sharp({ create: { width: 120, height: 90, channels: 3, background: { r: 80, g: 160, b: 220 } } }).jpeg().toBuffer();
  const fd = new FormData();
  fd.append('layout', '1-poster');
  fd.append('photos', new Blob([shot], { type: 'image/jpeg' }), 'shot-1.jpg');
  const compRes = await fetch(`${baseUrl}/api/sessions/${unlock.session.id}/complete`, { method: 'POST', body: fd });
  assert.equal(compRes.status, 200);

  // Public session includes Social CTA
  const pubRes = await (await fetch(`${baseUrl}/api/sessions/${unlock.session.id}/public`)).json();
  assert.equal(pubRes.socialHandle, 'IG: @baankrob');
  assert.equal(pubRes.socialHashtag, '#BaanKrobV85');

  // /download/zip returns valid ZIP containing A6 + raw shot
  const zipRes = await fetch(`${baseUrl}/api/sessions/${unlock.session.id}/download/zip`);
  assert.equal(zipRes.status, 200);
  assert.ok(zipRes.headers.get('content-type').includes('application/zip'));
  const zipBuf = Buffer.from(await zipRes.arrayBuffer());
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);
  assert.ok(zipBuf.includes(Buffer.from(`baan-krob-${unlock.session.id}-A6.png`)));
  assert.ok(zipBuf.includes(Buffer.from('raw-shots/shot-1.jpg')));

  // /api/admin/sessions search & payment filter
  inst.storage.addSession({ id: 'bk-cash-alpha', createdAt: new Date().toISOString(), frameName: 'Custom Neon', layout: '4-grid', paymentMethod: 'cash', printCount: 1, revenue: 100 });
  const cashOnly = await (await fetch(`${baseUrl}/api/admin/sessions?pay=cash&q=neon`, { headers: { Authorization: `Bearer ${token}` } })).json();
  assert.equal(cashOnly.total, 1);
  assert.equal(cashOnly.sessions[0].id, 'bk-cash-alpha');

  const noneMatch = await (await fetch(`${baseUrl}/api/admin/sessions?pay=free&q=neon`, { headers: { Authorization: `Bearer ${token}` } })).json();
  assert.equal(noneMatch.total, 0);
});

test('v8.5 backup: rotating snapshot strips adminPin, prunes old snapshots, and /api/admin/backup/download returns ZIP', async (t) => {
  const env = makeTempEnv('pb-v85-bak-');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock', useWorker: false, disableAutoBackup: true });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => { await inst.close(); env.cleanup(); });

  const { body: { token } } = await login(baseUrl, '1234');
  // Seed older snapshot dirs to verify maxSnapshots pruning
  const bakRoot = path.join(env.dataDir, 'backups');
  fs.mkdirSync(path.join(bakRoot, '2020-01-01'), { recursive: true });
  fs.mkdirSync(path.join(bakRoot, '2020-01-02'), { recursive: true });
  const snap = createRotatingSnapshot({ dataDir: env.dataDir, configPath: env.configPath, maxSnapshots: 2 });
  assert.equal(snap.ok, true);
  assert.ok(snap.files.includes('config.json'));
  const bakCfg = JSON.parse(fs.readFileSync(path.join(snap.snapshotDir, 'config.json'), 'utf8'));
  assert.equal('adminPin' in bakCfg, false, 'Backup config must redact adminPin');
  assert.equal(fs.existsSync(path.join(bakRoot, '2020-01-01')), false, 'Oldest snapshot should be pruned');

  const dlRes = await fetch(`${baseUrl}/api/admin/backup/download`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(dlRes.status, 200);
  const dlBuf = Buffer.from(await dlRes.arrayBuffer());
  assert.equal(dlBuf.readUInt32LE(0), 0x04034b50);
  assert.ok(dlBuf.includes(Buffer.from('data/db.json')));
  assert.ok(dlBuf.includes(Buffer.from('config.sanitized.json')));

  const directBuf = buildBackupZip({ dataDir: env.dataDir, configPath: env.configPath, framesDir: inst.storage.framesDir, storage: inst.storage });
  assert.ok(directBuf.length > 100);
});
