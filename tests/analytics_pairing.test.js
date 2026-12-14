const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('path');
const sharp = require('sharp');

const { createApp } = require('../src/server');

function makeTempEnv(prefix = 'pb-v4-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, dataDir: path.join(root, 'data'), configPath: path.join(root, 'config.json'), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

async function makePng(rgb = { r: 90, g: 140, b: 200 }) {
  return sharp({ create: { width: 320, height: 240, channels: 3, background: rgb } }).png().toBuffer();
}

async function login(baseUrl, pin = '1234') {
  const res = await fetch(`${baseUrl}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }) });
  return { status: res.status, body: await res.json() };
}

async function completeDummySession(baseUrl, hdr, { copies = 1, priceOverride, filter = 'natural' } = {}) {
  const unlockRes = await fetch(`${baseUrl}/api/admin/unlock`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ copies, ...(priceOverride !== undefined ? { priceOverride } : {}) }),
  });
  assert.equal(unlockRes.status, 200);
  const { session } = await unlockRes.json();

  const form = new FormData();
  const buf = await makePng();
  for (let i = 1; i <= 4; i += 1) form.append('photos', new Blob([buf], { type: 'image/png' }), `s${i}.png`);
  form.append('layout', '4-grid');
  form.append('filter', filter);

  const compRes = await fetch(`${baseUrl}/api/sessions/${session.id}/complete`, { method: 'POST', body: form });
  assert.equal(compRes.status, 200);
  const compBody = await compRes.json();
  await fetch(`${baseUrl}/api/sessions/${session.id}/finish`, { method: 'POST' });
  return compBody.session;
}

test('Profit ledger, package pricing + promo override, reprint cost, historical analytics surviving cleanup, and CSV export', async (t) => {
  const env = makeTempEnv('pb-an-');
  const inst = createApp({ dataDir: env.dataDir, configPath: env.configPath, printMode: 'mock', gifEnabled: false });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;
  t.after(async () => { await inst.close(); env.cleanup(); });

  const { body: auth } = await login(baseUrl, '1234');
  const hdr = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };

  // Set custom pricing: 1 copy = 120, 2 copies = 180, digital = 70, costPerPrint = 20
  const pSet = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PATCH',
    headers: hdr,
    body: JSON.stringify({ price1Copy: 120, price2Copies: 180, priceDigital: 70, costPerPrint: 20 }),
  });
  assert.equal(pSet.status, 200);

  // 1. Standard 2-copy session: revenue=180, cost=40, profit=140
  const s1 = await completeDummySession(baseUrl, hdr, { copies: 2, filter: 'soft-glow' });
  assert.equal(s1.revenue, 180);
  assert.equal(s1.cost, 40);
  assert.equal(s1.profit, 140);

  // 2. Promo free 1-copy session (priceOverride: 0): revenue=0, cost=20, profit=-20
  const s2 = await completeDummySession(baseUrl, hdr, { copies: 1, priceOverride: 0, filter: 'vintage' });
  assert.equal(s2.revenue, 0);
  assert.equal(s2.cost, 20);
  assert.equal(s2.profit, -20);

  // 3. Digital-only session: revenue=70, cost=0, profit=70
  const s3 = await completeDummySession(baseUrl, hdr, { copies: 0, filter: 'soft-glow' });
  assert.equal(s3.revenue, 70);
  assert.equal(s3.cost, 0);
  assert.equal(s3.profit, 70);

  // 4. Reprint s1 (+1 copy => +20 cost, -20 profit)
  const rp = await fetch(`${baseUrl}/api/admin/reprint`, { method: 'POST', headers: hdr, body: JSON.stringify({ sessionId: s1.id }) });
  assert.equal(rp.status, 200);

  // Total expected across 3 sessions: rev = 250, cost = 80 (40+20+0+20), profit = 170
  for (const range of ['today', '7d', '30d', 'month', 'all']) {
    const anRes = await fetch(`${baseUrl}/api/admin/analytics?range=${range}`, { headers: hdr });
    assert.equal(anRes.status, 200);
    const an = await anRes.json();
    assert.equal(an.summary.sessionsCount, 3);
    assert.equal(an.summary.printsCount, 4);
    assert.equal(an.summary.revenue, 250);
    assert.equal(an.summary.cost, 80);
    assert.equal(an.summary.profit, 170);
    assert.ok(an.series.length >= 1);
    assert.equal(an.topFilters[0].id, 'soft-glow');
    assert.equal(an.topFilters[0].count, 2);
  }

  // Cleanup disk sessions -> analytics ledger MUST survive!
  const cleanRes = await fetch(`${baseUrl}/api/admin/storage/cleanup`, { method: 'POST', headers: hdr, body: JSON.stringify({ olderThanDays: 0 }) });
  assert.equal(cleanRes.status, 200);
  const anAfter = await (await fetch(`${baseUrl}/api/admin/analytics?range=all`, { headers: hdr })).json();
  assert.equal(anAfter.summary.sessionsCount, 3);
  assert.equal(anAfter.summary.profit, 170);

  // Export CSV starts with UTF-8 BOM and contains rows
  const csvRes = await fetch(`${baseUrl}/api/admin/analytics/export?range=all`, { headers: hdr });
  assert.equal(csvRes.status, 200);
  const csvBuf = Buffer.from(await csvRes.arrayBuffer());
  assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const csvText = csvBuf.subarray(3).toString('utf8');
  assert.match(csvText, /วันที่,เวลา,รหัสรอบ,ตู้/);
  assert.match(csvText, new RegExp(s1.id));
});

test('Multi-booth pairing: handshake, wrong code rejected, combined today stats, remote unlock & reset, pairingCode kept secret', async (t) => {
  const env1 = makeTempEnv('pb-b1-');
  const env2 = makeTempEnv('pb-b2-');
  const b1 = createApp({ dataDir: env1.dataDir, configPath: env1.configPath, boothId: 'booth-1', boothName: 'ตู้หน้าร้าน', pairingCode: 'PAIR11', printMode: 'mock' });
  const b2 = createApp({ dataDir: env2.dataDir, configPath: env2.configPath, boothId: 'booth-2', boothName: 'ตู้หน้างาน', pairingCode: 'PAIR22', printMode: 'mock' });
  const net1 = await b1.start(0);
  const net2 = await b2.start(0);
  const url1 = `http://127.0.0.1:${net1.port}`;
  const url2 = `http://127.0.0.1:${net2.port}`;
  t.after(async () => { await b1.close(); await b2.close(); env1.cleanup(); env2.cleanup(); });

  // pairingCode never leaked on public /api/state
  const pubState2 = await (await fetch(`${url2}/api/state`)).json();
  assert.equal(pubState2.boothId, 'booth-2');
  assert.equal('pairingCode' in pubState2, false);

  const { body: auth1 } = await login(url1, '1234');
  const hdr1 = { Authorization: `Bearer ${auth1.token}`, 'Content-Type': 'application/json' };

  // Wrong pairing code rejected
  const badPair = await fetch(`${url1}/api/admin/peers`, { method: 'POST', headers: hdr1, body: JSON.stringify({ url: url2, pairingCode: 'WRONG' }) });
  assert.equal(badPair.status, 400);

  // Self-pairing rejected
  const selfPair = await fetch(`${url1}/api/admin/peers`, { method: 'POST', headers: hdr1, body: JSON.stringify({ url: url1, pairingCode: 'PAIR11' }) });
  assert.equal(selfPair.status, 400);

  // Valid pairing succeeds
  const okPair = await fetch(`${url1}/api/admin/peers`, { method: 'POST', headers: hdr1, body: JSON.stringify({ url: url2, pairingCode: 'PAIR22' }) });
  assert.equal(okPair.status, 201);
  const pairBody = await okPair.json();
  assert.equal(pairBody.peer.boothId, 'booth-2');
  assert.equal(pairBody.peer.boothName, 'ตู้หน้างาน');

  // Remote unlock booth-2 from booth-1
  const peerId = pairBody.peer.id;
  const rUnlock = await fetch(`${url1}/api/admin/peers/${peerId}/unlock`, { method: 'POST', headers: hdr1, body: JSON.stringify({ copies: 2 }) });
  assert.equal(rUnlock.status, 200);
  const st2AfterUnlock = await (await fetch(`${url2}/api/state`)).json();
  assert.equal(st2AfterUnlock.state, 'UNLOCKED');
  assert.equal(st2AfterUnlock.activeSession.copies, 2);

  // Remote reset booth-2 from booth-1
  const rReset = await fetch(`${url1}/api/admin/peers/${peerId}/reset`, { method: 'POST', headers: hdr1 });
  assert.equal(rReset.status, 200);
  const st2AfterReset = await (await fetch(`${url2}/api/state`)).json();
  assert.equal(st2AfterReset.state, 'STANDBY');

  // List peers & unpair
  const peersList = await (await fetch(`${url1}/api/admin/peers`, { headers: hdr1 })).json();
  assert.equal(peersList.peers.length, 1);
  assert.equal(peersList.peers[0].online, true);
  assert.equal(peersList.combinedToday.sessionsCount, 0);

  const delPeer = await fetch(`${url1}/api/admin/peers/${peerId}`, { method: 'DELETE', headers: hdr1 });
  assert.equal(delPeer.status, 200);
});
