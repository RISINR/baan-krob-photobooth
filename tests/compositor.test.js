const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const {
  compositeA6,
  generateGif,
  validateFramePng,
  generateCalibrationSheet,
} = require('../src/compositor');
const { CANVAS_WIDTH, CANVAS_HEIGHT, DPI, LAYOUTS } = require('../src/layouts');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const FRAMES_DIR = path.join(PROJECT_ROOT, 'data', 'frames');

const STARTER_FRAMES = [
  { filename: 'baan-krob-classic-grid.png', layoutId: '4-grid' },
  { filename: 'street-zine-feb-grid.png', layoutId: '4-grid' },
  { filename: 'baan-krob-dual-strip.png', layoutId: 'dual-strip' },
];

async function createSyntheticPhotos() {
  const colors = [
    { r: 210, g: 45, b: 60 },
    { r: 35, g: 95, b: 205 },
    { r: 40, g: 165, b: 95 },
    { r: 220, g: 130, b: 30 },
  ];

  return Promise.all(
    colors.map((bg) =>
      sharp({
        create: {
          width: 640,
          height: 480,
          channels: 3,
          background: bg,
        },
      })
        .png()
        .toBuffer()
    )
  );
}

async function samplePixel(filePath, x, y) {
  const { data, info } = await sharp(filePath)
    .extract({ left: x, top: y, width: 1, height: 1 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    r: data[0],
    g: data[1],
    b: data[2],
    a: info.channels >= 4 ? data[3] : 255,
    channels: info.channels,
  };
}

test('starter PNG frames exist with 1240x1748 RGBA and transparent slot centers', async () => {
  for (const frame of STARTER_FRAMES) {
    const framePath = path.join(FRAMES_DIR, frame.filename);
    assert.equal(fs.existsSync(framePath), true, `Missing starter frame: ${framePath}`);

    const meta = await sharp(framePath).metadata();
    assert.equal(meta.width, CANVAS_WIDTH, `${frame.filename} width`);
    assert.equal(meta.height, CANVAS_HEIGHT, `${frame.filename} height`);
    assert.equal(meta.hasAlpha, true, `${frame.filename} hasAlpha`);

    const layout = LAYOUTS[frame.layoutId];
    assert.ok(layout, `Layout ${frame.layoutId} must exist`);
    assert.ok(Array.isArray(layout.slots) && layout.slots.length > 0);

    for (let i = 0; i < layout.slots.length; i++) {
      const slot = layout.slots[i];
      const cx = Math.floor(slot.x + slot.width / 2);
      const cy = Math.floor(slot.y + slot.height / 2);
      const px = await samplePixel(framePath, cx, cy);
      assert.equal(
        px.a,
        0,
        `${frame.filename} slot ${i} center (${cx},${cy}) should be transparent (alpha=0), got ${px.a}`
      );
    }
  }
});

test('compositeA6 renders 4-grid and dual-strip layouts with filters at 1240x1748 300 DPI', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-comp-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const photos = await createSyntheticPhotos();

  const cases = [
    {
      name: '4-grid-natural',
      layoutId: '4-grid',
      filterId: 'natural',
      frameFile: 'baan-krob-classic-grid.png',
    },
    {
      name: '4-grid-zine-bw',
      layoutId: '4-grid',
      filterId: 'zine-bw',
      frameFile: 'street-zine-feb-grid.png',
    },
    {
      name: 'dual-strip-vintage',
      layoutId: 'dual-strip',
      filterId: 'vintage',
      frameFile: 'baan-krob-dual-strip.png',
    },
    {
      name: '4-grid-soft-glow-stamped',
      layoutId: '4-grid',
      filterId: 'soft-glow',
      frameFile: 'baan-krob-classic-grid.png',
      stampDate: true,
    },
  ];

  for (const c of cases) {
    const outputPath = path.join(tmpDir, `${c.name}.png`);
    const framePath = path.join(FRAMES_DIR, c.frameFile);

    const result = await compositeA6({
      photos,
      layoutId: c.layoutId,
      filterId: c.filterId,
      stampDate: Boolean(c.stampDate),
      framePath,
      outputPath,
    });

    assert.equal(result.width, CANVAS_WIDTH);
    assert.equal(result.height, CANVAS_HEIGHT);
    assert.equal(fs.existsSync(outputPath), true);

    const meta = await sharp(outputPath).metadata();
    assert.equal(meta.width, CANVAS_WIDTH, `${c.name} width`);
    assert.equal(meta.height, CANVAS_HEIGHT, `${c.name} height`);
    assert.equal(meta.density, DPI, `${c.name} density`);

    const slots = LAYOUTS[c.layoutId].slots;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const cx = Math.floor(slot.x + slot.width / 2);
      const cy = Math.floor(slot.y + slot.height / 2);
      const px = await samplePixel(outputPath, cx, cy);
      const isWhite = px.r >= 250 && px.g >= 250 && px.b >= 250;
      assert.equal(
        isWhite,
        false,
        `${c.name} slot ${i} center (${cx},${cy}) should contain rendered photo, got rgb(${px.r},${px.g},${px.b})`
      );

      if (c.filterId === 'zine-bw') {
        assert.ok(
          Math.abs(px.r - px.g) <= 2 && Math.abs(px.g - px.b) <= 2,
          `${c.name} slot ${i} should be grayscale, got rgb(${px.r},${px.g},${px.b})`
        );
      }
    }
  }
});

test('generateGif writes valid GIF89a animation > 1 KB', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-gif-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const photos = await createSyntheticPhotos();
  const outputPath = path.join(tmpDir, 'anim.gif');

  const res = await generateGif({
    photos,
    filterId: 'natural',
    outputPath,
  });

  assert.equal(fs.existsSync(outputPath), true);
  const buf = fs.readFileSync(outputPath);
  assert.ok(buf.length > 1024, `GIF should be > 1 KB, got ${buf.length} bytes`);
  assert.equal(buf.subarray(0, 6).toString('ascii'), 'GIF89a');
  assert.equal(res.frameCount, 4);
});

test('validateFramePng detects transparent slots, opaque warning, and invalid inputs', async () => {
  const starterBuf = fs.readFileSync(path.join(FRAMES_DIR, 'baan-krob-classic-grid.png'));
  const validRes = await validateFramePng(starterBuf, '4-grid');
  assert.equal(validRes.valid, true);
  assert.equal(validRes.transparentSlots, 4);
  assert.equal(validRes.totalSlots, 4);
  assert.equal(validRes.warning, null);

  const opaquePng = await sharp({
    create: { width: CANVAS_WIDTH, height: CANVAS_HEIGHT, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
  })
    .png()
    .toBuffer();
  const warnRes = await validateFramePng(opaquePng, '4-grid');
  assert.equal(warnRes.valid, true);
  assert.equal(warnRes.transparentSlots, 0);
  assert.ok(warnRes.warning && warnRes.warning.includes('0/4'));

  const jpegBuf = await sharp({
    create: { width: 100, height: 100, channels: 3, background: '#000000' },
  })
    .jpeg()
    .toBuffer();
  const badFormatRes = await validateFramePng(jpegBuf, '4-grid');
  assert.equal(badFormatRes.valid, false);

  const corruptRes = await validateFramePng(Buffer.from('not-an-image'), '4-grid');
  assert.equal(corruptRes.valid, false);
});

test('generateCalibrationSheet writes 1240x1748 @ 300 DPI PNG', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-cal-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const outPath = path.join(tmpDir, 'calibration.png');
  const res = await generateCalibrationSheet(outPath);
  assert.equal(res.width, CANVAS_WIDTH);
  assert.equal(res.height, CANVAS_HEIGHT);
  assert.equal(res.dpi, DPI);
  assert.equal(fs.existsSync(outPath), true);

  const meta = await sharp(outPath).metadata();
  assert.equal(meta.width, CANVAS_WIDTH);
  assert.equal(meta.height, CANVAS_HEIGHT);
  assert.equal(meta.density, DPI);
});
