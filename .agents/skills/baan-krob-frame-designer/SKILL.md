---
name: baan-krob-frame-designer
description: >-
  คู่มือออกแบบและเพิ่มกรอบรูป A6 (1240x1748 @ 300 DPI) สำหรับ Baan Krob Photobooth
  ทั้ง 5 เลย์เอาต์ (1-poster, 2-grid, 4-grid, dual-strip, 6-grid), ข้อกำหนด PNG RGBA
  ช่องโปร่งใส Alpha=0, โซนวันที่, การลงทะเบียนใน starter frames และทดสอบด้วย npm test.
  Design, cut out, register, and verify A6 RGBA PNG event frames across all 5 Baan Krob layouts.
---

# Baan Krob A6 Frame Designer Guide

Use this skill when designing, generating, registering, or validating custom event frames for **Baan Krob Art & Frame Photobooth**.

## 1. Canvas & Export Specification

- **Canvas dimensions:** `1240 × 1748` px (`A6` portrait `105 × 148 mm`)
- **Resolution / DPI:** `300 DPI`
- **File format:** 32-bit **RGBA PNG** (`hasAlpha: true`)
- **Slot cutout requirement (`Alpha = 0`):**
  - Every photo slot area in the frame PNG **must have `alpha = 0`** (`RGBA(0, 0, 0, 0)`) so captured photos placed underneath show cleanly.
  - Frame borders, artwork, headers, footers, and stickers around slots remain opaque (`alpha = 255`) or semi-transparent overlays outside slot centers.
  - `validateFramePng(buffer, layoutId)` in `src/compositor.js` samples a `9×9` region at each slot center and warns if average alpha `>= 250`. Starter verification in `scripts/generate-starter-frames.js` and `tests/v50_studio_livegif.test.js` strictly asserts `alpha === 0` at every slot center and opaque border at `(10, 10)`.
  - When rendering from SVG via Sharp, always run `punchTransparentSlots(data, width, height, slots)` (already built into `scripts/generate-starter-frames.js`) so anti-aliased edges or backdrop rects never leave `alpha > 0` inside slot rectangles.

---

## 2. All 5 A6 Layout Slot Coordinates (`src/layouts.js`)

All coordinates are in pixels on the `1240 × 1748` canvas:

### `1-poster` (1 shot, 1 slot)
- Description: ภาพเดี่ยวขนาดใหญ่เต็มใบสไตล์โปสเตอร์/โพลารอยด์บนกระดาษ A6
- Slots:
  - `shotIndex: 0` → `x: 90, y: 180, width: 1060, height: 1320`

### `2-grid` (2 shots, 2 slots)
- Description: ภาพคู่บนล่าง 2 ช่องสไตล์โปสการ์ดแกลเลอรีบนกระดาษ A6
- Slots:
  - `shotIndex: 0` → `x: 90, y: 180, width: 1060, height: 640`
  - `shotIndex: 1` → `x: 90, y: 860, width: 1060, height: 640`

### `4-grid` (4 shots, 4 slots)
- Description: ภาพ 4 ช่องขนาดใหญ่บนกระดาษ A6
- Slots:
  - `shotIndex: 0` → `x: 60, y: 172, width: 542, height: 660`
  - `shotIndex: 1` → `x: 638, y: 172, width: 542, height: 660`
  - `shotIndex: 2` → `x: 60, y: 868, width: 542, height: 660`
  - `shotIndex: 3` → `x: 638, y: 868, width: 542, height: 660`

### `dual-strip` (4 shots, 8 slots — 2×6 twin strips, `cutLineX: 620`)
- Description: 4 ช่องเรียงแนวตั้ง 2 แถบคู่ สำหรับตัดแบ่งให้เพื่อน (cut vertically along `x = 620`)
- Left strip slots (`x: 40`, `width: 540`, `height: 344`):
  - `shotIndex: 0` → `x: 40, y: 96, width: 540, height: 344`
  - `shotIndex: 1` → `x: 40, y: 464, width: 540, height: 344`
  - `shotIndex: 2` → `x: 40, y: 832, width: 540, height: 344`
  - `shotIndex: 3` → `x: 40, y: 1200, width: 540, height: 344`
- Right strip slots (`x: 660`, `width: 540`, `height: 344`):
  - `shotIndex: 0` → `x: 660, y: 96, width: 540, height: 344`
  - `shotIndex: 1` → `x: 660, y: 464, width: 540, height: 344`
  - `shotIndex: 2` → `x: 660, y: 832, width: 540, height: 344`
  - `shotIndex: 3` → `x: 660, y: 1200, width: 540, height: 344`

### `6-grid` (6 shots, 6 slots)
- Description: ภาพ 6 ช่อง 2×3 บนกระดาษ A6 ครบทุกช็อต
- Slots:
  - `shotIndex: 0` → `x: 60, y: 172, width: 542, height: 432`
  - `shotIndex: 1` → `x: 638, y: 172, width: 542, height: 432`
  - `shotIndex: 2` → `x: 60, y: 634, width: 542, height: 432`
  - `shotIndex: 3` → `x: 638, y: 634, width: 542, height: 432`
  - `shotIndex: 4` → `x: 60, y: 1096, width: 542, height: 432`
  - `shotIndex: 5` → `x: 638, y: 1096, width: 542, height: 432`

---

## 3. Date-Stamp Safe Zones (`buildDateStampSvg` in `src/compositor.js`)

When `stampDate` is enabled, `compositeA6` and `generateFramedLiveGif` overlay `YYYY.MM.DD` in `#2c2420` with a white stroke (`opacity: 0.82`) on top of the frame:

- **`1-poster`, `2-grid`, `4-grid`, `6-grid`:**
  - Anchor: `x = 1140`, `y = 1703`, `text-anchor="end"`, `font-size="19"`
  - **Safe zone:** Keep bottom-right area (`x: 960–1145, y: 1678–1715`) free of overlapping footer text or busy logos.
- **`dual-strip`:**
  - Left strip anchor: `x = 310`, `y = 1714`, `text-anchor="middle"`, `font-size="16"`
  - Right strip anchor: `x = 930`, `y = 1714`, `text-anchor="middle"`, `font-size="16"`
  - **Safe zone:** Keep the bottom-center of each strip (`x: 220–400` and `x: 840–1020`, `y: 1692–1724`) clear of footer text, barcodes, or heavy ornaments.

---

## 4. Workflow: Adding New Event Frames

### Option A: Code-Managed Starter / Event Frame (Recommended for built-in packs)

1. **Add SVG generator in `scripts/generate-starter-frames.js`:**
   - Write a `build<ThemeName>Svg()` function returning a `1240 × 1748` SVG (`viewBox="0 0 1240 1748"`).
   - Keep slot borders slightly outside `slot.x / slot.y / slot.width / slot.height`, and avoid placing text or stickers inside slot bounds or date-stamp safe zones.
   - Add an entry to the `targets` array in `generateStarterFrames()`:
     ```js
     {
       filename: 'my-event-4grid.png',
       svg: buildMyEventSvg(),
       slots: LAYOUTS['4-grid'].slots
     }
     ```
2. **Register metadata in `src/storage.js`:**
   - Append the frame spec to `STARTER_FRAME_SPECS`:
     ```js
     {
       id: 'starter-my-event-4grid',
       filename: 'my-event-4grid.png',
       name: 'ชื่อกรอบงานอีเวนต์ (4 ช่อง)',
       layout: '4-grid',
       isStarter: true
     }
     ```
   - Increment `STARTER_SEED_VERSION` in `src/storage.js` (so existing `data/db.json` installations automatically merge the new frame on startup).
   - If you increment starter frame count or `STARTER_SEED_VERSION`, also update the assertions in `tests/v50_studio_livegif.test.js` (`STARTER_FRAME_SPECS.length` and `persisted.starterSeedVersion`).
3. **Generate & verify the PNG files:**
   ```powershell
   node scripts/generate-starter-frames.js
   ```
   This writes the RGBA PNGs to `data/frames/` and runs `verifyFrame` (`1240×1748`, `hasAlpha`, `alpha === 0` at every slot center, opaque corner at `(10, 10)`).
4. **Run the full test suite:**
   ```powershell
   npm.cmd test
   ```
   Confirm all tests pass (`100% pass`) before deploying or committing.

### Option B: One-Off Custom PNG via Admin UI
- Export a `1240 × 1748` RGBA PNG with transparent (`Alpha = 0`) cutouts matching one of the 5 layouts above.
- Upload in **Admin Panel → Frames** (or `POST /api/admin/frames` with multipart `file`, `name`, `layout`). The server validates slot transparency via `validateFramePng` and normalizes to `1240 × 1748` RGBA.
