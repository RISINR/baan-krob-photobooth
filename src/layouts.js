const CANVAS_WIDTH = 1240;
const CANVAS_HEIGHT = 1748;
const DPI = 300;

const LAYOUTS = {
  '1-poster': {
    id: '1-poster',
    name: 'โปสเตอร์ 1 ช่อง (A6)',
    description: 'ภาพเดี่ยวขนาดใหญ่เต็มใบสไตล์โปสเตอร์/โพลารอยด์บนกระดาษ A6',
    photoCount: 1,
    slots: [
      { shotIndex: 0, x: 90, y: 180, width: 1060, height: 1320 }
    ]
  },
  '2-grid': {
    id: '2-grid',
    name: 'โปสการ์ด 2 ช่อง (A6)',
    description: 'ภาพคู่บนล่าง 2 ช่องสไตล์โปสการ์ดแกลเลอรีบนกระดาษ A6',
    photoCount: 2,
    slots: [
      { shotIndex: 0, x: 90, y: 180, width: 1060, height: 640 },
      { shotIndex: 1, x: 90, y: 860, width: 1060, height: 640 }
    ]
  },
  '4-grid': {
    id: '4-grid',
    name: 'ตาราง 4 ช่อง (A6)',
    description: 'ภาพ 4 ช่องขนาดใหญ่บนกระดาษ A6',
    photoCount: 4,
    slots: [
      { shotIndex: 0, x: 60, y: 172, width: 542, height: 660 },
      { shotIndex: 1, x: 638, y: 172, width: 542, height: 660 },
      { shotIndex: 2, x: 60, y: 868, width: 542, height: 660 },
      { shotIndex: 3, x: 638, y: 868, width: 542, height: 660 }
    ]
  },
  'dual-strip': {
    id: 'dual-strip',
    name: 'สตริปคู่ 2x6 (ตัดแบ่งได้ 2 แถบ)',
    description: '4 ช่องเรียงแนวตั้ง 2 แถบคู่ สำหรับตัดแบ่งให้เพื่อน',
    photoCount: 4,
    cutLineX: 620,
    slots: [0, 1, 2, 3].flatMap((i) => [
      { shotIndex: i, x: 40, y: 96 + i * 368, width: 540, height: 344 },
      { shotIndex: i, x: 660, y: 96 + i * 368, width: 540, height: 344 }
    ])
  },
  '6-grid': {
    id: '6-grid',
    name: 'คอลลาจ 6 ช่อง (A6)',
    description: 'ภาพ 6 ช่อง 2x3 บนกระดาษ A6 ครบทุกช็อต',
    photoCount: 6,
    slots: [
      { shotIndex: 0, x: 60, y: 172, width: 542, height: 432 },
      { shotIndex: 1, x: 638, y: 172, width: 542, height: 432 },
      { shotIndex: 2, x: 60, y: 634, width: 542, height: 432 },
      { shotIndex: 3, x: 638, y: 634, width: 542, height: 432 },
      { shotIndex: 4, x: 60, y: 1096, width: 542, height: 432 },
      { shotIndex: 5, x: 638, y: 1096, width: 542, height: 432 }
    ]
  }
};

const FILTERS = {
  natural: { id: 'natural', name: 'ธรรมชาติ (Natural)', cssFilter: 'brightness(1.03) saturate(1.06)' },
  'soft-glow': { id: 'soft-glow', name: 'เกาหลีละมุน (Soft Glow)', cssFilter: 'brightness(1.09) contrast(0.94) saturate(1.06)' },
  'zine-bw': { id: 'zine-bw', name: 'ขาวดำ Zine', cssFilter: 'grayscale(1) contrast(1.45) brightness(0.96)' },
  vintage: { id: 'vintage', name: 'ฟิล์มวินเทจ', cssFilter: 'sepia(0.32) contrast(1.06) brightness(1.03) saturate(0.82)' }
};

module.exports = {
  CANVAS_WIDTH, CANVAS_HEIGHT, DPI, LAYOUTS, FILTERS,
  getLayout: (id) => LAYOUTS[id] || null,
  getFilter: (id) => FILTERS[id] || FILTERS.natural
};
