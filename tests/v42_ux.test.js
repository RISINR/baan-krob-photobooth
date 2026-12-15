const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const { buildDateStampSvg, compositeA6 } = require('../src/compositor');
const { CANVAS_WIDTH, CANVAS_HEIGHT, DPI, LAYOUTS } = require('../src/layouts');
const { createApp } = require('../src/server');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const FRAMES_DIR = path.join(PROJECT_ROOT, 'data', 'frames');

function expectedDateLabel() {
  const d = new Date();
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

async function createSyntheticPhotos() {
  const colors = [
    { r: 215, g: 55, b: 65 },
    { r: 40, g: 105, b: 205 },
    { r: 45, g: 165, b: 95 },
    { r: 225, g: 140, b: 35 },
  ];
  return Promise.all(
    colors.map((bg) =>
      sharp({ create: { width: 640, height: 480, channels: 3, background: bg } }).png().toBuffer()
    )
  );
}

test('buildDateStampSvg("4-grid") outputs safe-zone (1140, 1703) with YYYY.MM.DD', () => {
  const dateStr = expectedDateLabel();
  for (const svgBuf of [buildDateStampSvg(), buildDateStampSvg('4-grid')]) {
    const svg = svgBuf.toString('utf8');
    assert.match(svg, /\b\d{4}\.\d{2}\.\d{2}\b/);
    assert.ok(svg.includes(`>${dateStr}</text>`), `Expected Gregorian date ${dateStr}`);
    assert.ok(svg.includes(`width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}"`));
    assert.ok(svg.includes('x="1140" y="1703"'));
    assert.ok(svg.includes('text-anchor="end"'));
    assert.ok(svg.includes('font-size="19"'));
    assert.ok(svg.includes('letter-spacing="1.5"'));
    assert.ok(svg.includes('fill="#2c2420"'));
    assert.ok(svg.includes('stroke="#ffffff"'));
    assert.ok(svg.includes('stroke-width="3.5"'));
    assert.ok(svg.includes('paint-order="stroke"'));
    assert.ok(svg.includes('opacity="0.82"'));
    assert.equal((svg.match(/<text\b/g) || []).length, 1);
  }
});

test('buildDateStampSvg("dual-strip") outputs two centered stamps at (310, 1714) and (930, 1714)', () => {
  const dateStr = expectedDateLabel();
  const svg = buildDateStampSvg('dual-strip').toString('utf8');
  assert.match(svg, /\b\d{4}\.\d{2}\.\d{2}\b/);
  assert.equal((svg.match(/<text\b/g) || []).length, 2);
  assert.ok(svg.includes(`width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}"`));
  assert.ok(svg.includes('x="310" y="1714"'));
  assert.ok(svg.includes('x="930" y="1714"'));
  assert.ok(svg.includes('text-anchor="middle"'));
  assert.ok(svg.includes('font-size="16"'));
  assert.ok(svg.includes('letter-spacing="1.5"'));
  assert.ok(svg.includes('fill="#2c2420"'));
  assert.ok(svg.includes('stroke="#ffffff"'));
  assert.ok(svg.includes('stroke-width="3"'));
  assert.ok(svg.includes('paint-order="stroke"'));
  assert.ok(svg.includes('opacity="0.82"'));
  assert.equal(svg.split(`>${dateStr}</text>`).length - 1, 2);
});

test('compositeA6 with stampDate: true succeeds for 4-grid and dual-strip at 1240x1748 @ 300 DPI', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-v42-comp-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const photos = await createSyntheticPhotos();
  const cases = [
    { name: '4-grid-classic', layoutId: '4-grid', frameFile: 'baan-krob-classic-grid.png' },
    { name: '4-grid-zine', layoutId: '4-grid', frameFile: 'street-zine-feb-grid.png' },
    { name: 'dual-strip', layoutId: 'dual-strip', frameFile: 'baan-krob-dual-strip.png' },
  ];

  for (const c of cases) {
    const framePath = path.join(FRAMES_DIR, c.frameFile);
    const stampedPath = path.join(tmpDir, `${c.name}-stamped.png`);
    const unstampedPath = path.join(tmpDir, `${c.name}-plain.png`);

    const res = await compositeA6({
      photos,
      layoutId: c.layoutId,
      filterId: 'natural',
      stampDate: true,
      framePath: fs.existsSync(framePath) ? framePath : undefined,
      outputPath: stampedPath,
    });
    await compositeA6({
      photos,
      layoutId: c.layoutId,
      filterId: 'natural',
      stampDate: false,
      framePath: fs.existsSync(framePath) ? framePath : undefined,
      outputPath: unstampedPath,
    });

    assert.equal(res.width, CANVAS_WIDTH);
    assert.equal(res.height, CANVAS_HEIGHT);
    assert.equal(res.dpi, DPI);

    const meta = await sharp(stampedPath).metadata();
    assert.equal(meta.width, 1240, `${c.name} width`);
    assert.equal(meta.height, 1748, `${c.name} height`);
    assert.equal(meta.density, 300, `${c.name} DPI`);

    const slot0 = LAYOUTS[c.layoutId].slots[0];
    const cx = Math.floor(slot0.x + slot0.width / 2);
    const cy = Math.floor(slot0.y + slot0.height / 2);
    const { data: slotPx } = await sharp(stampedPath)
      .extract({ left: cx, top: cy, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.equal(slotPx[0] >= 250 && slotPx[1] >= 250 && slotPx[2] >= 250, false);

    // Confirm stamped output actually differs from unstamped in the stamp band
    const bandTop = c.layoutId === 'dual-strip' ? 1690 : 1680;
    const bandHeight = 45;
    const stampedBand = await sharp(stampedPath)
      .extract({ left: 0, top: bandTop, width: CANVAS_WIDTH, height: bandHeight })
      .raw()
      .toBuffer();
    const plainBand = await sharp(unstampedPath)
      .extract({ left: 0, top: bandTop, width: CANVAS_WIDTH, height: bandHeight })
      .raw()
      .toBuffer();
    assert.equal(Buffer.compare(stampedBand, plainBand) === 0, false, `${c.name} date stamp should render pixels`);
  }
});

test('GET /api/state exposes pricing, cameraDeviceId, and filter tuning without secret leaks', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-v42-state-'));
  const dataDir = path.join(root, 'data');
  const configPath = path.join(root, 'config.json');

  const secretPin = '9876';
  const secretWifi = 'SuperSecretWifiPass!42';
  const secretPair = 'PAIR99';
  fs.writeFileSync(configPath, JSON.stringify({
    adminPin: secretPin,
    wifiSsid: 'BaanKrob-5G',
    wifiPassword: secretWifi,
    pairingCode: secretPair,
    price1Copy: 120,
    price2Copies: 180,
    priceDigital: 70,
    cameraDeviceId: 'usb-cam-42',
    filterBrightness: 1.12,
    filterContrast: 1.08,
    filterSaturation: 0.95,
  }, null, 2));

  const inst = createApp({ dataDir, configPath, printMode: 'mock' });
  const net = await inst.start(0);
  const baseUrl = `http://127.0.0.1:${net.port}`;

  t.after(async () => {
    await inst.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const res = await fetch(`${baseUrl}/api/state`);
  assert.equal(res.status, 200);
  const rawBody = await res.text();
  const payload = JSON.parse(rawBody);

  assert.equal(payload.price1Copy, 120);
  assert.equal(payload.price2Copies, 180);
  assert.equal(payload.priceDigital, 70);
  assert.equal(payload.cameraDeviceId, 'usb-cam-42');
  assert.equal(payload.filterBrightness, 1.12);
  assert.equal(payload.filterContrast, 1.08);
  assert.equal(payload.filterSaturation, 0.95);

  assert.equal('adminPin' in payload, false);
  assert.equal('wifiPassword' in payload, false);
  assert.equal('pairingCode' in payload, false);
  assert.equal(rawBody.includes(secretPin), false);
  assert.equal(rawBody.includes(secretWifi), false);
  assert.equal(rawBody.includes(secretPair), false);
});
