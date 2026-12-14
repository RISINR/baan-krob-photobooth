const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { CANVAS_WIDTH, CANVAS_HEIGHT, DPI, LAYOUTS } = require('../src/compositor');

const FRAMES_DIR = path.resolve(__dirname, '..', 'data', 'frames');

function punchTransparentSlots(rgbaBuffer, width, height, slots) {
  for (const slot of slots) {
    const xStart = Math.max(0, slot.x);
    const yStart = Math.max(0, slot.y);
    const xEnd = Math.min(width, slot.x + slot.width);
    const yEnd = Math.min(height, slot.y + slot.height);

    for (let y = yStart; y < yEnd; y += 1) {
      const rowOffset = y * width * 4;
      for (let x = xStart; x < xEnd; x += 1) {
        const idx = rowOffset + x * 4;
        rgbaBuffer[idx] = 0;
        rgbaBuffer[idx + 1] = 0;
        rgbaBuffer[idx + 2] = 0;
        rgbaBuffer[idx + 3] = 0;
      }
    }
  }
}

async function renderFrameFromSvg(svgString, slots, outputPath) {
  const { data, info } = await sharp(Buffer.from(svgString))
    .resize(CANVAS_WIDTH, CANVAS_HEIGHT, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  punchTransparentSlots(data, info.width, info.height, slots);

  await sharp(data, {
    raw: {
      width: info.width,
      height: info.height,
      channels: 4
    }
  })
    .withMetadata({ density: DPI })
    .png()
    .toFile(outputPath);

  await verifyFrame(outputPath, slots);
}

async function verifyFrame(filePath, slots) {
  const meta = await sharp(filePath).metadata();
  if (meta.width !== CANVAS_WIDTH || meta.height !== CANVAS_HEIGHT) {
    throw new Error(`${filePath}: expected ${CANVAS_WIDTH}x${CANVAS_HEIGHT}, got ${meta.width}x${meta.height}`);
  }
  if (!meta.hasAlpha) {
    throw new Error(`${filePath}: expected alpha channel`);
  }

  const { data } = await sharp(filePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i];
    const cx = Math.floor(slot.x + slot.width / 2);
    const cy = Math.floor(slot.y + slot.height / 2);
    const idx = (cy * CANVAS_WIDTH + cx) * 4;
    const alpha = data[idx + 3];
    if (alpha !== 0) {
      throw new Error(`${filePath}: slot ${i} center (${cx},${cy}) alpha is ${alpha}, expected 0`);
    }
  }

  const cornerAlpha = data[(10 * CANVAS_WIDTH + 10) * 4 + 3];
  if (cornerAlpha === 0) {
    throw new Error(`${filePath}: border at (10,10) is transparent, expected opaque frame`);
  }
}

function cornerFiligree(cx, cy, sx, sy, color) {
  return `
    <g transform="translate(${cx}, ${cy}) scale(${sx}, ${sy})">
      <path d="M 0 0 L 44 0 L 44 6 L 6 6 L 6 44 L 0 44 Z" fill="${color}"/>
      <path d="M 14 14 L 34 14 L 34 18 L 18 18 L 18 34 L 14 34 Z" fill="${color}" opacity="0.85"/>
      <polygon points="24,24 31,20 27,27" fill="${color}"/>
    </g>
  `;
}

function buildClassicGridSvg() {
  const slots = LAYOUTS['4-grid'].slots;

  const slotFrames = slots
    .map(
      (s) => `
      <rect x="${s.x - 10}" y="${s.y - 10}" width="${s.width + 20}" height="${s.height + 20}" fill="#2C221E"/>
      <rect x="${s.x - 6}" y="${s.y - 6}" width="${s.width + 12}" height="${s.height + 12}" fill="#C79B4B"/>
      <rect x="${s.x - 2}" y="${s.y - 2}" width="${s.width + 4}" height="${s.height + 4}" fill="#FAF6EE"/>
      <rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" fill="#000000" fill-opacity="0"/>
    `
    )
    .join('\n');

  return `
  <svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" viewBox="0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}">
    <defs>
      <linearGradient id="creamBg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#FCF9F2"/>
        <stop offset="50%" stop-color="#F6EFE2"/>
        <stop offset="100%" stop-color="#EFE5D4"/>
      </linearGradient>
    </defs>

    <!-- Warm Art Gallery Backdrop -->
    <rect x="0" y="0" width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" fill="url(#creamBg)"/>

    <!-- Classic Outer Frame Moldings -->
    <rect x="18" y="18" width="${CANVAS_WIDTH - 36}" height="${CANVAS_HEIGHT - 36}" fill="none" stroke="#2C221E" stroke-width="5"/>
    <rect x="28" y="28" width="${CANVAS_WIDTH - 56}" height="${CANVAS_HEIGHT - 56}" fill="none" stroke="#C79B4B" stroke-width="2.5"/>
    <rect x="35" y="35" width="${CANVAS_WIDTH - 70}" height="${CANVAS_HEIGHT - 70}" fill="none" stroke="#8F6A2E" stroke-width="1"/>

    <!-- Gold/Ochre Corner Accents -->
    ${cornerFiligree(38, 38, 1, 1, '#B8863B')}
    ${cornerFiligree(CANVAS_WIDTH - 38, 38, -1, 1, '#B8863B')}
    ${cornerFiligree(38, CANVAS_HEIGHT - 38, 1, -1, '#B8863B')}
    ${cornerFiligree(CANVAS_WIDTH - 38, CANVAS_HEIGHT - 38, -1, -1, '#B8863B')}

    <!-- Top Gallery Header -->
    <line x1="160" y1="74" x2="430" y2="74" stroke="#C79B4B" stroke-width="1.5"/>
    <polygon points="620,66 628,74 620,82 612,74" fill="#C79B4B"/>
    <line x1="810" y1="74" x2="1080" y2="74" stroke="#C79B4B" stroke-width="1.5"/>

    <text x="620" y="114" text-anchor="middle" font-family="Georgia, Times New Roman, serif" font-size="38" font-weight="bold" letter-spacing="6" fill="#2C221E">
      BAAN KROB ART &amp; FRAME
    </text>
    <text x="620" y="144" text-anchor="middle" font-family="Georgia, Times New Roman, serif" font-size="16" letter-spacing="5" fill="#8C672A">
      FINE FRAMING GALLERY • PHOTOBOOTH ARCHIVE
    </text>

    <!-- Slot Borders -->
    ${slotFrames}

    <!-- Bottom Gallery Footer -->
    <line x1="140" y1="1584" x2="1100" y2="1584" stroke="#C79B4B" stroke-width="1.5"/>
    <polygon points="620,1576 628,1584 620,1592 612,1584" fill="#2C221E"/>

    <text x="620" y="1638" text-anchor="middle" font-family="Georgia, Times New Roman, serif" font-size="28" font-weight="bold" letter-spacing="3" fill="#2C221E">
      Loei Rajabhat • Est. Art &amp; Framing
    </text>
    <text x="620" y="1674" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="15" letter-spacing="4" fill="#7A5B2B">
      HANDCRAFTED MEMORIES • FEBRUARY STREET ART
    </text>
  </svg>
  `;
}

function buildHalftonePattern() {
  const dots = [];
  for (let y = 16; y < 180; y += 22) {
    for (let x = 16; x < 340; x += 22) {
      const r = Math.max(1.2, 4.4 - x / 90);
      dots.push(`<circle cx="${x}" cy="${y}" r="${r.toFixed(1)}" fill="#F4C430" opacity="0.22"/>`);
    }
  }
  return dots.join('');
}

function buildStreetZineSvg() {
  const slots = LAYOUTS['4-grid'].slots;

  const slotFrames = slots
    .map((s, idx) => {
      const accent = idx % 2 === 0 ? '#FF3B5C' : '#F4C430';
      return `
      <rect x="${s.x - 10}" y="${s.y - 10}" width="${s.width + 20}" height="${s.height + 20}" fill="#0D0D10"/>
      <rect x="${s.x - 6}" y="${s.y - 6}" width="${s.width + 12}" height="${s.height + 12}" fill="${accent}"/>
      <rect x="${s.x - 2}" y="${s.y - 2}" width="${s.width + 4}" height="${s.height + 4}" fill="#F5F2EB"/>
    `;
    })
    .join('\n');

  const halftone = buildHalftonePattern();

  return `
  <svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" viewBox="0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}">
    <!-- Bold Charcoal Zine Canvas -->
    <rect x="0" y="0" width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" fill="#17171C"/>

    <!-- Subtle Zine Grid Lines -->
    <rect x="20" y="20" width="${CANVAS_WIDTH - 40}" height="${CANVAS_HEIGHT - 40}" fill="none" stroke="#2D2D36" stroke-width="2"/>
    <rect x="26" y="26" width="${CANVAS_WIDTH - 52}" height="${CANVAS_HEIGHT - 52}" fill="none" stroke="#FF3B5C" stroke-width="2" stroke-dasharray="14 8"/>

    <!-- Halftone & Spray Accents -->
    <g transform="translate(26, 26)">${halftone}</g>
    <g transform="translate(${CANVAS_WIDTH - 26}, ${CANVAS_HEIGHT - 26}) rotate(180)">${halftone}</g>

    <!-- Spray Paint Dots -->
    <circle cx="95" cy="148" r="5" fill="#FF3B5C" opacity="0.8"/>
    <circle cx="114" cy="140" r="2.5" fill="#F4C430" opacity="0.9"/>
    <circle cx="1128" cy="48" r="6" fill="#F4C430" opacity="0.85"/>
    <circle cx="1150" cy="64" r="3" fill="#FF3B5C" opacity="0.9"/>
    <circle cx="110" cy="1615" r="7" fill="#FF3B5C" opacity="0.85"/>
    <circle cx="132" cy="1635" r="3" fill="#F5F2EB" opacity="0.7"/>
    <circle cx="1125" cy="1605" r="5" fill="#F4C430" opacity="0.85"/>

    <!-- Top Zine Header -->
    <rect x="60" y="48" width="185" height="36" fill="#F4C430"/>
    <text x="152" y="72" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="18" font-weight="900" letter-spacing="2" fill="#17171C">
      ISSUE NO. 02
    </text>

    <rect x="970" y="48" width="210" height="36" fill="#FF3B5C"/>
    <text x="1075" y="72" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="18" font-weight="900" letter-spacing="2" fill="#FFFFFF">
      LOEI • THAILAND
    </text>

    <rect x="265" y="54" width="685" height="72" fill="#0D0D10" stroke="#F5F2EB" stroke-width="3"/>
    <text x="607" y="103" text-anchor="middle" font-family="Impact, Arial Black, Arial, sans-serif" font-size="44" letter-spacing="5" fill="#F5F2EB">
      FEB STREET ART • LOEI
    </text>

    <text x="620" y="149" text-anchor="middle" font-family="Courier New, monospace" font-size="17" font-weight="bold" letter-spacing="4" fill="#F4C430">
      /// BAAN KROB STREET ARCHIVE ///
    </text>

    <!-- Slot Borders -->
    ${slotFrames}

    <!-- Mustard & Coral Tape Strips (placed outside slot bounds) -->
    <g transform="translate(60, 162) rotate(-14)">
      <rect x="-34" y="-14" width="84" height="24" fill="#F4C430" opacity="0.92"/>
    </g>
    <g transform="translate(1180, 162) rotate(14)">
      <rect x="-50" y="-14" width="84" height="24" fill="#FF3B5C" opacity="0.92"/>
    </g>
    <g transform="translate(60, 1538) rotate(12)">
      <rect x="-34" y="-12" width="84" height="24" fill="#FF3B5C" opacity="0.92"/>
    </g>
    <g transform="translate(1180, 1538) rotate(-12)">
      <rect x="-50" y="-12" width="84" height="24" fill="#F4C430" opacity="0.92"/>
    </g>

    <!-- Bottom Zine Footer -->
    <rect x="190" y="1576" width="860" height="84" fill="#F5F2EB"/>
    <rect x="200" y="1584" width="320" height="68" fill="#FF3B5C"/>
    <text x="360" y="1629" text-anchor="middle" font-family="Impact, Arial Black, Arial, sans-serif" font-size="34" letter-spacing="3" fill="#FFFFFF">
      ZINE EDITION
    </text>

    <text x="780" y="1615" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="23" font-weight="bold" letter-spacing="2" fill="#17171C">
      BAAN KROB ART &amp; FRAME
    </text>
    <text x="780" y="1643" text-anchor="middle" font-family="Courier New, monospace" font-size="16" font-weight="bold" letter-spacing="2" fill="#4A4A55">
      LOEI RAJABHAT • FEB PHOTOBOOTH
    </text>

    <!-- Zine Barcode Strip -->
    <g transform="translate(390, 1682)">
      <rect x="0" y="0" width="4" height="28" fill="#F5F2EB"/>
      <rect x="9" y="0" width="9" height="28" fill="#F5F2EB"/>
      <rect x="24" y="0" width="3" height="28" fill="#F5F2EB"/>
      <rect x="33" y="0" width="7" height="28" fill="#F4C430"/>
      <rect x="46" y="0" width="4" height="28" fill="#F5F2EB"/>
      <rect x="55" y="0" width="11" height="28" fill="#F5F2EB"/>
      <rect x="72" y="0" width="3" height="28" fill="#FF3B5C"/>
      <rect x="81" y="0" width="8" height="28" fill="#F5F2EB"/>
      <rect x="95" y="0" width="4" height="28" fill="#F5F2EB"/>
      <rect x="106" y="0" width="6" height="28" fill="#F5F2EB"/>
      <text x="300" y="21" text-anchor="middle" font-family="Courier New, monospace" font-size="16" font-weight="bold" letter-spacing="3" fill="#A0A0B0">
        2026 • STREET PRINT 02
      </text>
    </g>
  </svg>
  `;
}

function buildDualStripSide(offsetX, slots) {
  const centerX = offsetX + 310;
  const sideSlots = slots.filter((s) => s.x >= offsetX && s.x < offsetX + 620);

  const slotFrames = sideSlots
    .map(
      (s) => `
      <rect x="${s.x - 6}" y="${s.y - 6}" width="${s.width + 12}" height="${s.height + 12}" fill="#24201E"/>
      <rect x="${s.x - 2}" y="${s.y - 2}" width="${s.width + 4}" height="${s.height + 4}" fill="#C79B4B"/>
    `
    )
    .join('\n');

  return `
    <!-- Strip Outer Trim -->
    <rect x="${offsetX + 18}" y="18" width="584" height="${CANVAS_HEIGHT - 36}" fill="none" stroke="#24201E" stroke-width="3"/>
    <rect x="${offsetX + 24}" y="24" width="572" height="${CANVAS_HEIGHT - 48}" fill="none" stroke="#C79B4B" stroke-width="1.5"/>

    <!-- Strip Header -->
    <text x="${centerX}" y="58" text-anchor="middle" font-family="Georgia, Times New Roman, serif" font-size="28" font-weight="bold" letter-spacing="5" fill="#24201E">
      BAAN KROB
    </text>
    <line x1="${offsetX + 120}" y1="71" x2="${offsetX + 500}" y2="71" stroke="#C79B4B" stroke-width="1.5"/>
    <text x="${centerX}" y="86" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="12" letter-spacing="4" fill="#8C672A">
      ART &amp; FRAME • DUAL STRIP
    </text>

    <!-- Strip Slots -->
    ${slotFrames}

    <!-- Strip Footer -->
    <line x1="${offsetX + 90}" y1="1576" x2="${offsetX + 530}" y2="1576" stroke="#C79B4B" stroke-width="1.5"/>
    <polygon points="${centerX},1569 ${centerX + 7},1576 ${centerX},1583 ${centerX - 7},1576" fill="#24201E"/>

    <text x="${centerX}" y="1624" text-anchor="middle" font-family="Georgia, Times New Roman, serif" font-size="30" font-weight="bold" letter-spacing="3" fill="#24201E">
      BAAN KROB
    </text>
    <text x="${centerX}" y="1658" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="20" font-weight="bold" letter-spacing="2" fill="#B8863B">
      Loei Street Art
    </text>
    <text x="${centerX}" y="1692" text-anchor="middle" font-family="Courier New, monospace" font-size="14" letter-spacing="3" fill="#5A524C">
      LOEI RAJABHAT • FEB EDITION
    </text>
  `;
}

function buildDualStripSvg() {
  const slots = LAYOUTS['dual-strip'].slots;
  const cutX = LAYOUTS['dual-strip'].cutLineX;

  return `
  <svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" viewBox="0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}">
    <defs>
      <linearGradient id="stripBg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#FAF7F0"/>
        <stop offset="100%" stop-color="#F2EAE0"/>
      </linearGradient>
    </defs>

    <!-- Clean Cream Dual Strip Canvas -->
    <rect x="0" y="0" width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" fill="url(#stripBg)"/>

    ${buildDualStripSide(0, slots)}
    ${buildDualStripSide(620, slots)}

    <!-- Center Cut Guide along x = ${cutX} -->
    <line x1="${cutX}" y1="0" x2="${cutX}" y2="${CANVAS_HEIGHT}" stroke="#7A726B" stroke-width="2" stroke-dasharray="12 10"/>
    <!-- Scissor / Cut Marker Badge -->
    <rect x="${cutX - 16}" y="22" width="32" height="22" rx="4" fill="#FAF7F0" stroke="#7A726B" stroke-width="1.5"/>
    <text x="${cutX}" y="37" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="11" font-weight="bold" fill="#5A524C">
      CUT
    </text>
    <rect x="${cutX - 16}" y="${CANVAS_HEIGHT - 44}" width="32" height="22" rx="4" fill="#FAF7F0" stroke="#7A726B" stroke-width="1.5"/>
    <text x="${cutX}" y="${CANVAS_HEIGHT - 29}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="11" font-weight="bold" fill="#5A524C">
      CUT
    </text>
  </svg>
  `;
}

async function generateStarterFrames() {
  fs.mkdirSync(FRAMES_DIR, { recursive: true });

  const targets = [
    {
      filename: 'baan-krob-classic-grid.png',
      svg: buildClassicGridSvg(),
      slots: LAYOUTS['4-grid'].slots
    },
    {
      filename: 'street-zine-feb-grid.png',
      svg: buildStreetZineSvg(),
      slots: LAYOUTS['4-grid'].slots
    },
    {
      filename: 'baan-krob-dual-strip.png',
      svg: buildDualStripSvg(),
      slots: LAYOUTS['dual-strip'].slots
    }
  ];

  const results = [];
  for (const target of targets) {
    const outPath = path.join(FRAMES_DIR, target.filename);
    await renderFrameFromSvg(target.svg, target.slots, outPath);
    results.push(outPath);
    console.log(`Generated and verified: ${outPath}`);
  }

  return results;
}

if (require.main === module) {
  generateStarterFrames().catch((err) => {
    console.error('Failed to generate starter frames:', err);
    process.exit(1);
  });
}

module.exports = { generateStarterFrames };
