const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../src/server');
const { createConfigManager } = require('../src/config');
const { createStorage } = require('../src/storage');

function makeTempEnv(prefix = 'pb-p3-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, dataDir: path.join(root, 'data'), configPath: path.join(root, 'config.json'), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('config validates receiptWidthMm (58 or 80) and storage Shift Z-Report isolates closed shifts accurately', () => {
  const env = makeTempEnv('pb-p3-unit-');
  const cm = createConfigManager({ dataDir: env.dataDir, configPath: env.configPath });
  assert.equal(cm.get().receiptWidthMm, 80);
  cm.update({ receiptWidthMm: 58 });
  assert.equal(cm.get().receiptWidthMm, 58);
  assert.throws(() => cm.update({ receiptWidthMm: 72 }));

  const st = createStorage({ dataDir: env.dataDir });
  st.addSession({ id: 's-1', createdAt: new Date().toISOString(), layout: '4-grid', filter: 'natural', printCount: 1, revenue: 100, cost: 15, paymentMethod: 'cash' });
  st.addSession({ id: 's-2', createdAt: new Date().toISOString(), layout: '4-grid', filter: 'natural', printCount: 2, revenue: 150, cost: 30, paymentMethod: 'transfer' });
  st.addSession({ id: 's-3', createdAt: new Date().toISOString(), layout: '4-grid', filter: 'natural', printCount: 0, revenue: 0, cost: 0, paymentMethod: 'free' });

  const openSum = st.getCurrentShiftSummary();
  assert.equal(openSum.sessionsCount, 3);
  assert.equal(openSum.revenue, 250);
  assert.equal(openSum.byPayment.cash.revenue, 100);
  assert.equal(openSum.byPayment.transfer.revenue, 150);
  assert.equal(openSum.byPayment.free.count, 1);

  const closed = st.closeShift({ openingCash: 500, actualCash: 590, note: 'Morning shift' });
  assert.equal(closed.expectedCash, 600);
  assert.equal(closed.actualCash, 590);
  assert.equal(closed.cashDiff, -10);
  assert.equal(closed.note, 'Morning shift');

  // After closing, open shift starts empty even if next session shares same timestamp
  const nextSumEmpty = st.getCurrentShiftSummary();
  assert.equal(nextSumEmpty.sessionsCount, 0);
  assert.equal(nextSumEmpty.revenue, 0);

  st.addSession({ id: 's-4', createdAt: new Date().toISOString(), layout: '1-poster', filter: 'natural', printCount: 1, revenue: 100, cost: 15, paymentMethod: 'cash' });
  const nextSumOne = st.getCurrentShiftSummary();
  assert.equal(nextSumOne.sessionsCount, 1);
  assert.equal(nextSumOne.revenue, 100);

  env.cleanup();
});

test('GET /api/admin/shifts, POST /api/admin/shifts/close persistence, and /admin POS thermal markup', async (t) => {
  const env = makeTempEnv('pb-p3-api-');
  let inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  let net = await inst.start(0);
  let baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => { await inst.close(); env.cleanup(); });

  assert.equal((await fetch(`${baseUrl}/api/admin/shifts`)).status, 401);

  const loginRes = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: '1234' })
  });
  const { token } = await loginRes.json();
  const hdr = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  inst.storage.addSession({ id: 'api-s1', createdAt: new Date().toISOString(), layout: '4-grid', filter: 'natural', printCount: 1, revenue: 100, cost: 15, paymentMethod: 'cash' });

  const badClose = await fetch(`${baseUrl}/api/admin/shifts/close`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ openingCash: -50 })
  });
  assert.equal(badClose.status, 400);

  const closeRes = await fetch(`${baseUrl}/api/admin/shifts/close`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ openingCash: 300, actualCash: 400, note: 'Evening check' })
  });
  assert.equal(closeRes.status, 201);
  const closeBody = await closeRes.json();
  assert.equal(closeBody.ok, true);
  assert.equal(closeBody.shift.expectedCash, 400);
  assert.equal(closeBody.shift.cashDiff, 0);
  assert.equal(closeBody.current.sessionsCount, 0);

  // Persists across restart
  await inst.close();
  inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock' });
  net = await inst.start(0);
  baseUrl = `http://127.0.0.1:${net.port}`;

  const listRes = await (await fetch(`${baseUrl}/api/admin/shifts`, { headers: hdr })).json();
  assert.equal(listRes.ok, true);
  assert.equal(listRes.shifts.length, 1);
  assert.equal(listRes.shifts[0].note, 'Evening check');

  const html = await (await fetch(`${baseUrl}/admin`)).text();
  for (const id of ['thermal-print-root', 'shift-panel', 'sm-print-slip', 'print-latest-slip-btn', 'receipt-w-58', 'receipt-w-80']) {
    assert.ok(html.includes(`id="${id}"`), `Missing #${id} in /admin`);
  }
});
