const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../src/server');
const { createConfigManager } = require('../src/config');
const { buildWindowsPrintScript, buildLinuxPrintArgs, parseCupsPageSizeOptions } = require('../src/printer');
const { runPreflight } = require('../scripts/preflight');

function makeTempEnv(prefix = 'pb-ops-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, dataDir: path.join(root, 'data'), configPath: path.join(root, 'config.json'), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('printer helpers support Fujifilm/KG/100x150 on Windows and Linux CUPS args/lpoptions parsing', () => {
  const ps = buildWindowsPrintScript({ filePath: 'C:\\tmp\\a6.png', copies: 2, printerName: 'FUJIFILM ASK-300' });
  assert.match(ps, /FUJIFILM ASK-300/);
  assert.match(ps, /100\\s\*\[x×\]\\s\*150/);
  assert.match(ps, /\\bKG\\b/);

  const parsed = parseCupsPageSizeOptions('PageSize/Media Size: Letter *4x6.Borderless 100x150mm A6\nDuplex/Double-Sided: *None');
  assert.deepEqual(parsed, ['Letter', '4x6.Borderless', '100x150mm', 'A6']);

  const args = buildLinuxPrintArgs({ filePath: '/tmp/out.png', copies: 2, printerName: 'Fujifilm_DX100', media: '100x150mm' });
  assert.equal(args[0], '-n');
  assert.equal(args[1], '2');
  assert.ok(args.includes('media=100x150mm'));
  assert.ok(args.includes('fit-to-page'));
  assert.ok(args.includes('-d'));
  assert.ok(args.includes('Fujifilm_DX100'));
});

test('config.js validates paperRemaining, paperLowThreshold, and diskWarnMB bounds', () => {
  const env = makeTempEnv('pb-cfg-ops-');
  const cm = createConfigManager({ dataDir: env.dataDir, configPath: env.configPath });
  assert.equal(cm.get().paperRemaining, 100);
  assert.equal(cm.get().paperLowThreshold, 20);
  assert.equal(cm.get().diskWarnMB, 500);

  cm.update({ paperRemaining: 150, paperLowThreshold: 30, diskWarnMB: 1000 });
  assert.equal(cm.get().paperRemaining, 150);
  assert.equal(cm.get().paperLowThreshold, 30);
  assert.equal(cm.get().diskWarnMB, 1000);

  assert.throws(() => cm.update({ paperRemaining: -1 }));
  assert.throws(() => cm.update({ diskWarnMB: 10 }));
  env.cleanup();
});

test('GET /api/admin/health, POST /api/admin/paper, live paper deduction, and preflight report', async (t) => {
  const env = makeTempEnv('pb-health-');
  const fakeLivePrinter = {
    listPrinters: async () => [{ name: 'Fujifilm ASK-300', isDefault: true, status: 'Ready' }],
    printImage: async ({ copies }) => ({ printed: true, mode: 'live', copies, simulated: false, message: 'OK' })
  };
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'live', printer: fakeLivePrinter });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => { await inst.close(); env.cleanup(); });

  assert.equal((await fetch(`${baseUrl}/api/admin/health`)).status, 401);

  const loginRes = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: '1234' })
  });
  const { token } = await loginRes.json();
  const hdr = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  const h1 = await (await fetch(`${baseUrl}/api/admin/health`, { headers: hdr })).json();
  assert.equal(h1.ok, true);
  assert.equal(h1.health.isDefaultPin, true);
  assert.equal(h1.health.paperRemaining, 100);
  assert.equal('adminPin' in h1.health, false);

  // Set paper low and verify paperLow flag triggers
  const pSet = await (await fetch(`${baseUrl}/api/admin/paper`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ action: 'set', amount: 15, paperLowThreshold: 20 })
  })).json();
  assert.equal(pSet.ok, true);
  assert.equal(pSet.paperRemaining, 15);
  assert.equal(pSet.health.paperLow, true);

  // Calibration live print deducts 1 sheet
  const cal = await (await fetch(`${baseUrl}/api/admin/printers/test`, { method: 'POST', headers: hdr })).json();
  assert.equal(cal.ok, true);
  const hAfterPrint = await (await fetch(`${baseUrl}/api/admin/health`, { headers: hdr })).json();
  assert.equal(hAfterPrint.health.paperRemaining, 14);

  // Add +100 roll
  const pAdd = await (await fetch(`${baseUrl}/api/admin/paper`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ action: 'add', amount: 100 })
  })).json();
  assert.equal(pAdd.paperRemaining, 114);
  assert.equal(pAdd.health.paperLow, false);

  // Changing PIN flips isDefaultPin -> false
  const pinRes = await fetch(`${baseUrl}/api/admin/pin`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ currentPin: '1234', newPin: '4321' })
  });
  assert.equal(pinRes.status, 200);
  const h2 = await (await fetch(`${baseUrl}/api/admin/health`, { headers: hdr })).json();
  assert.equal(h2.health.isDefaultPin, false);

  // /api/admin/storage includes freeDiskMB
  const st = await (await fetch(`${baseUrl}/api/admin/storage`, { headers: hdr })).json();
  assert.ok('freeDiskMB' in st);

  // /admin contains paper meter & ops alerts markup
  const adminHtml = await (await fetch(`${baseUrl}/admin`)).text();
  assert.ok(adminHtml.includes('id="ops-alerts"'));
  assert.ok(adminHtml.includes('id="paper-remaining-val"'));

  // Preflight check runs cleanly
  const pre = await runPreflight({ quick: true });
  assert.equal(typeof pre.ok, 'boolean');
  assert.ok(Array.isArray(pre.checks) && pre.checks.length >= 5);
});
