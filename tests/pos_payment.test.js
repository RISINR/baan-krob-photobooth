const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStateMachine } = require('../src/stateMachine');
const { createApp } = require('../src/server');

function makeTempEnv(prefix = 'pb-pos-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, dataDir: path.join(root, 'data'), configPath: path.join(root, 'config.json'), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('stateMachine.unlock handles paymentMethod defaults, explicit values, and validation', () => {
  const sm = createStateMachine();

  const s1 = sm.unlock({ copies: 1 });
  assert.equal(s1.paymentMethod, 'cash');
  sm.forceReset();

  const s2 = sm.unlock({ copies: 1, revenue: 0 });
  assert.equal(s2.paymentMethod, 'free');
  sm.forceReset();

  const s3 = sm.unlock({ copies: 2, revenue: 150, paymentMethod: 'transfer' });
  assert.equal(s3.paymentMethod, 'transfer');
  sm.forceReset();

  assert.throws(() => sm.unlock({ copies: 1, paymentMethod: 'crypto' }), { statusCode: 400 });
  sm.dispose();
});

test('POST /api/admin/unlock paymentMethod, analytics breakdown, CSV export, and /admin POS markup', async (t) => {
  const env = makeTempEnv();
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock', gifEnabled: false });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => { await inst.close(); env.cleanup(); });

  const loginRes = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: '1234' }),
  });
  const { token } = await loginRes.json();
  const hdr = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // Invalid paymentMethod rejected
  const badRes = await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ copies: 1, paymentMethod: 'card' }),
  });
  assert.equal(badRes.status, 400);

  // Unlock with transfer -> persisted on activeSession & /api/state
  const u1 = await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ copies: 1, paymentMethod: 'transfer' }),
  });
  assert.equal(u1.status, 200);
  const b1 = await u1.json();
  assert.equal(b1.session.paymentMethod, 'transfer');
  assert.equal(b1.session.revenue, 100);
  const st1 = await (await fetch(`${baseUrl}/api/state`)).json();
  assert.equal(st1.activeSession.paymentMethod, 'transfer');
  await fetch(`${baseUrl}/api/admin/reset`, { method: 'POST', headers: hdr });

  // Unlock with free (without priceOverride -> revenue 0)
  const u2 = await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ copies: 1, paymentMethod: 'free' }),
  });
  assert.equal(u2.status, 200);
  const b2 = await u2.json();
  assert.equal(b2.session.paymentMethod, 'free');
  assert.equal(b2.session.revenue, 0);
  await fetch(`${baseUrl}/api/admin/reset`, { method: 'POST', headers: hdr });

  // Unlock omitted -> defaults to cash (or free if priceOverride: 0)
  const u3 = await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ copies: 2 }),
  });
  assert.equal(u3.status, 200);
  const b3 = await u3.json();
  assert.equal(b3.session.paymentMethod, 'cash');
  assert.equal(b3.session.revenue, 150);
  await fetch(`${baseUrl}/api/admin/reset`, { method: 'POST', headers: hdr });

  const u4 = await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ copies: 1, priceOverride: 0 }),
  });
  assert.equal(u4.status, 200);
  const b4 = await u4.json();
  assert.equal(b4.session.paymentMethod, 'free');
  await fetch(`${baseUrl}/api/admin/reset`, { method: 'POST', headers: hdr });

  // Persist sessions in storage and verify analytics + CSV export
  const nowIso = new Date().toISOString();
  inst.storage.addSession({ id: 'bk-pos-1', createdAt: nowIso, completedAt: nowIso, copiesRequested: 1, printCount: 1, revenue: 100, cost: 20, paymentMethod: 'transfer', frameName: 'Classic', filter: 'natural', layout: '4-grid' });
  inst.storage.addSession({ id: 'bk-pos-2', createdAt: nowIso, completedAt: nowIso, copiesRequested: 1, printCount: 1, revenue: 0, cost: 20, paymentMethod: 'free', frameName: 'Classic', filter: 'natural', layout: '4-grid' });
  inst.storage.addSession({ id: 'bk-pos-3', createdAt: nowIso, completedAt: nowIso, copiesRequested: 2, printCount: 2, revenue: 150, cost: 40, paymentMethod: 'cash', frameName: 'Classic', filter: 'natural', layout: '4-grid' });

  const anRes = await fetch(`${baseUrl}/api/admin/analytics?range=today`, { headers: hdr });
  assert.equal(anRes.status, 200);
  const an = await anRes.json();
  assert.equal(an.byPayment.cash.count, 1);
  assert.equal(an.byPayment.cash.revenue, 150);
  assert.equal(an.byPayment.transfer.count, 1);
  assert.equal(an.byPayment.transfer.revenue, 100);
  assert.equal(an.byPayment.free.count, 1);
  assert.equal(an.byPayment.free.revenue, 0);
  assert.equal(an.rows[0].paymentMethod, 'cash');
  assert.equal(an.rows[1].paymentMethod, 'free');
  assert.equal(an.rows[2].paymentMethod, 'transfer');

  const csvRes = await fetch(`${baseUrl}/api/admin/analytics/export?range=today`, { headers: hdr });
  assert.equal(csvRes.status, 200);
  const csvText = Buffer.from(await csvRes.arrayBuffer()).subarray(3).toString('utf8');
  assert.match(csvText, /paymentMethod/);
  assert.match(csvText, /"transfer"/);
  assert.match(csvText, /"free"/);
  assert.match(csvText, /"cash"/);

  const html = await (await fetch(`${baseUrl}/admin`)).text();
  for (const needle of [
    'id="pos-mode-btn"',
    'data-pay="cash"',
    'data-pay="transfer"',
    'data-pay="free"',
    'id="an-pay-breakdown"',
    'data-tab="control"',
    'data-tab="analytics"',
    'data-tab="printer"',
    'data-tab="frames"',
    'data-tab="gallery"',
    'data-tab="settings"',
    '<kbd class="kbd-hint">F1</kbd>',
    '<kbd class="kbd-hint">F2</kbd>',
    '<kbd class="kbd-hint">F3</kbd>',
    '<kbd class="kbd-hint kbd-hint-inv">Enter</kbd>',
    '<kbd class="kbd-hint">Alt+R</kbd>',
  ]) {
    assert.ok(html.includes(needle), `Expected /admin HTML to contain ${needle}`);
  }
});
