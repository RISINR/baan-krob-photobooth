(function (global) {
  'use strict';
  const FLAGS = {
    th: '<svg viewBox="0 0 24 16" width="22" height="15"><rect width="24" height="16" fill="#A51931"/><rect y="2.7" width="24" height="10.6" fill="#F4F5F8"/><rect y="5.3" width="24" height="5.4" fill="#2D2A4A"/></svg>',
    en: '<svg viewBox="0 0 24 16" width="22" height="15"><rect width="24" height="16" fill="#012169"/><path d="M0 0l24 16M24 0L0 16" stroke="#FFF" stroke-width="3"/><path d="M0 0l24 16M24 0L0 16" stroke="#C8102E" stroke-width="1.5"/><path d="M12 0v16M0 8h24" stroke="#FFF" stroke-width="4.5"/><path d="M12 0v16M0 8h24" stroke="#C8102E" stroke-width="2.5"/></svg>',
    zh: '<svg viewBox="0 0 24 16" width="22" height="15"><rect width="24" height="16" fill="#DE2910"/><polygon points="5,2 6.2,5.6 3.1,3.4 6.9,3.4 3.8,5.6" fill="#FFDE00"/><circle cx="9.2" cy="2.5" r="0.7" fill="#FFDE00"/><circle cx="10.5" cy="4.2" r="0.7" fill="#FFDE00"/><circle cx="10.3" cy="6.4" r="0.7" fill="#FFDE00"/><circle cx="8.8" cy="7.7" r="0.7" fill="#FFDE00"/></svg>',
    lo: '<svg viewBox="0 0 24 16" width="22" height="15"><rect width="24" height="16" fill="#CE1126"/><rect y="4" width="24" height="8" fill="#002868"/><circle cx="12" cy="8" r="3" fill="#FFF"/></svg>'
  };
  const LANGS = [
    { code: 'th', label: 'ไทย', short: 'TH' }, { code: 'en', label: 'English', short: 'EN' },
    { code: 'zh', label: '中文', short: 'ZH' }, { code: 'lo', label: 'ລາວ', short: 'LO' }
  ];
  const DICT = {
    th: {
      standbyTitle: 'พร้อมถ่าย — กรุณาติดต่อเคาน์เตอร์เพื่อเปิดรอบ', standbySub: 'ถ่ายสนุกก่อน แล้วค่อยเลือกกรอบและโทนสีได้เต็มตา',
      stepShoot: '1. ถ่ายรูป', stepDecorate: '2. เลือกกรอบ & โทน', stepGet: '3. รับภาพ + QR',
      wsConnected: 'เชื่อมต่อแล้ว', wsConnecting: 'กำลังเชื่อมต่อ...', copiesPrint: 'พิมพ์ {n} ใบ', copiesDigital: 'ไฟล์ดิจิทัลเท่านั้น',
      chooseLang: 'เลือกภาษา / Language', frameTitle: 'เลือกกรอบรูป', startShoot: 'เริ่มถ่ายภาพ',
      layoutGrid: '4 ช่อง A6', layoutStrip: 'สตริปคู่ 2x6', noFrames: 'ยังไม่มีกรอบรูปที่เปิดใช้งาน',
      shotProgress: 'ช็อตที่ {n} / {total}', pressToStart: 'แตะปุ่ม หรือกด Space / Enter เพื่อเริ่มถ่าย', poseHint: 'มองกล้องและโพสท่าได้เลย!',
      demoBtn: 'เปิดกล้องจำลอง (Demo)', camError: 'ไม่พบกล้องเว็บแคม หรือไม่ได้รับอนุญาตให้ใช้กล้อง',
      studioTitle: 'เลือกกรอบ • แต่งภาพ', pick4Hint: 'แตะเพื่อสลับเลือก 4 ช็อตจาก {total} ภาพ',
      filterTitle: 'โทนสีภาพ', filterNatural: 'ธรรมชาติ', filterZineBw: 'ขาวดำ Zine', filterVintage: 'ฟิล์มวินเทจ',
      retakeOnce: 'ถ่ายใหม่ (1 ครั้ง)', confirmPrint: 'ยืนยันและพิมพ์ภาพ', processing: 'กำลังแต่งรูปและสร้างไฟล์...',
      resultTitle: 'ภาพของคุณพร้อมแล้ว!', tabPhoto: 'ภาพพิมพ์ A6', tabGif: 'ภาพเคลื่อนไหว GIF',
      qrBadge: 'สแกนรับไฟล์ลงมือถือ', qrHint: 'เชื่อม Wi-Fi ของร้านแล้วสแกนเพื่อบันทึกภาพ A6, GIF และรูปต้นฉบับ',
      printSending: 'กำลังพิมพ์ {n} ใบ • พร้อมดาวน์โหลดแล้ว!', printMock: 'กำลังพิมพ์ {n} ใบ (โหมดทดสอบ) • พร้อมดาวน์โหลดแล้ว!',
      printDigital: 'พร้อมดาวน์โหลดแล้ว! (ไฟล์ดิจิทัล)', printFailed: 'บันทึกภาพแล้ว แต่สั่งพิมพ์ไม่สำเร็จ',
      autoLock: 'กลับหน้าหลักใน {s} วินาที', finishBtn: 'เสร็จสิ้น / กลับหน้าแรก',
      dlSub: 'บันทึกรูปภาพ A6, GIF และภาพต้นฉบับลงมือถือได้ทันที', dlLoading: 'กำลังโหลดรูปภาพของคุณ...',
      dlNotFound: 'ไม่พบรอบถ่ายรูปนี้', dlNotFoundSub: 'ลิงก์อาจไม่ถูกต้องหรือข้อมูลถูกลบแล้ว กรุณาติดต่อเคาน์เตอร์',
      dlPhotoBtn: 'บันทึกรูปภาพ (A6)', dlGifBtn: 'บันทึกภาพเคลื่อนไหว (GIF)', dlRawTitle: 'ภาพต้นฉบับทั้ง 4 ช็อต', dlRawBtn: 'บันทึกช็อตที่ {n}'
    },
    en: {
      standbyTitle: 'Ready — Please ask the counter to start a session', standbySub: 'Shoot first, then pick your frame & filter on the live preview',
      stepShoot: '1. Snap Shots', stepDecorate: '2. Pick Frame & Filter', stepGet: '3. Print & QR',
      wsConnected: 'Connected', wsConnecting: 'Reconnecting...', copiesPrint: '{n} Print(s)', copiesDigital: 'Digital Only',
      chooseLang: 'Language', frameTitle: 'Choose Frame', startShoot: 'Start Shooting',
      layoutGrid: '4-Grid A6', layoutStrip: 'Dual 2x6 Strip', noFrames: 'No active frames available',
      shotProgress: 'Shot {n} / {total}', pressToStart: 'Tap button or press Space / Enter to start', poseHint: 'Look at the camera & pose!',
      demoBtn: 'Enable Demo Camera', camError: 'No webcam detected or camera permission denied',
      studioTitle: 'Pick Frame & Filter', pick4Hint: 'Tap to pick/swap 4 of {total} shots',
      filterTitle: 'Filter Tone', filterNatural: 'Natural', filterZineBw: 'Zine B&W', filterVintage: 'Vintage Film',
      retakeOnce: 'Retake Once', confirmPrint: 'Confirm & Finish', processing: 'Processing photos & creating files...',
      resultTitle: 'Your Photos Are Ready!', tabPhoto: 'A6 Print', tabGif: 'Animated GIF',
      qrBadge: 'Scan to Download', qrHint: 'Join shop Wi-Fi and scan to save A6 photo, GIF & raw shots',
      printSending: 'Printing {n} copy/copies • Ready to download!', printMock: 'Printing {n} copy/copies (Test Mode) • Ready!',
      printDigital: 'Ready to download! (Digital Only)', printFailed: 'Saved! Print failed — please ask staff to reprint',
      autoLock: 'Returning home in {s}s', finishBtn: 'Done / Back Home',
      dlSub: 'Save your A6 print, GIF, and raw shots directly to your phone', dlLoading: 'Loading your photos...',
      dlNotFound: 'Session Not Found', dlNotFoundSub: 'This link may be invalid or expired. Please check at the counter.',
      dlPhotoBtn: 'Save Photo (A6)', dlGifBtn: 'Save Animation (GIF)', dlRawTitle: 'All 4 Original Shots', dlRawBtn: 'Save Shot {n}'
    },
    zh: {
      standbyTitle: '准备就绪 — 请联系柜台开启拍摄', standbySub: '先尽情拍摄，再实时预览更换相框和滤镜',
      stepShoot: '1. 拍摄照片', stepDecorate: '2. 选相框与滤镜', stepGet: '3. 打印与扫码',
      wsConnected: '已连接', wsConnecting: '重新连接中...', copiesPrint: '打印 {n} 张', copiesDigital: '仅电子版',
      chooseLang: '选择语言 / Language', frameTitle: '选择相框', startShoot: '开始拍摄',
      layoutGrid: 'A6 四宫格', layoutStrip: '双联 2x6 竖条', noFrames: '暂无可用相框',
      shotProgress: '第 {n} / {total} 张', pressToStart: '点击按钮或按 Space / Enter 开始', poseHint: '请看镜头，准备摆拍！',
      demoBtn: '开启模拟相机 (Demo)', camError: '未检测到摄像头或权限被拒绝',
      studioTitle: '选择相框与滤镜', pick4Hint: '从 {total} 张中挑选 4 张（点击替换）',
      filterTitle: '滤镜色调', filterNatural: '自然原色', filterZineBw: '黑白 Zine', filterVintage: '复古胶片',
      retakeOnce: '重拍一次', confirmPrint: '确认并生成照片', processing: '正在合成照片与 GIF...',
      resultTitle: '照片已完成！', tabPhoto: 'A6 成品图', tabGif: '动态 GIF',
      qrBadge: '扫码保存至手机', qrHint: '连接门店 Wi-Fi 后扫码下载 A6 照片、GIF 及原图',
      printSending: '正在打印 {n} 张 • 可扫码下载！', printMock: '正在打印 {n} 张（测试模式）• 可扫码下载！',
      printDigital: '已可下载！（仅电子版）', printFailed: '照片已保存，但打印失败，请联系店员',
      autoLock: '{s} 秒后自动返回主页', finishBtn: '完成 / 返回首页',
      dlSub: '立即将 A6 照片、GIF 与 4 张原图保存至手机', dlLoading: '正在加载照片...',
      dlNotFound: '未找到该拍摄记录', dlNotFoundSub: '链接无效或已过期，请联系柜台人员',
      dlPhotoBtn: '保存照片 (A6)', dlGifBtn: '保存动图 (GIF)', dlRawTitle: '全部 4 张原图', dlRawBtn: '保存第 {n} 张'
    },
    lo: {
      standbyTitle: 'ພ້ອມຖ່າຍ — ກະລຸນາຕິດຕໍ່ເຄົາເຕີເພື່ອເປີດຮອບ', standbySub: 'ຖ່າຍຮູບກ່ອນ ແລ້ວຄ່ອຍເລືອກຂອບຮູບ ແລະ ໂທນສີແບບເຫັນພາບຈິງ',
      stepShoot: '1. ຖ່າຍຮູບ', stepDecorate: '2. ເລືອກຂອບ & ສີ', stepGet: '3. ຮັບຮູບ + QR',
      wsConnected: 'ເຊື່ອມຕໍ່ແລ້ວ', wsConnecting: 'ກຳລັງເຊື່ອມຕໍ່...', copiesPrint: 'ພິມ {n} ໃບ', copiesDigital: 'ໄຟລ໌ດິຈິຕອລເທົ່ານັ້ນ',
      chooseLang: 'ເລືອກພາສາ / Language', frameTitle: 'ເລືອກຂອບຮູບ', startShoot: 'ເລີ່ມຖ່າຍຮູບ',
      layoutGrid: '4 ຊ່ອງ A6', layoutStrip: 'ສະຕຣິບຄູ່ 2x6', noFrames: 'ຍັງບໍ່ມີຂອບຮູບທີ່ເປີດໃຊ້',
      shotProgress: 'ຊ໋ອດທີ {n} / {total}', pressToStart: 'ກົດປຸ່ມ ຫຼື Space / Enter ເພື່ອເລີ່ມ', poseHint: 'ເບິ່ງກ້ອງແລ້ວໂພສທ່າ!',
      demoBtn: 'ເປີດກ້ອງຈຳລອງ (Demo)', camError: 'ບໍ່ພົບກ້ອງ ຫຼື ບໍ່ໄດ້ຮັບອະນຸຍາດໃຊ້ກ້ອງ',
      studioTitle: 'ເລືອກຂອບ • ແຕ່ງຮູບ', pick4Hint: 'ແຕະເພື່ອເລືອກ 4 ຮູບຈາກ {total} ຮູບ',
      filterTitle: 'ໂທນສີຮູບ', filterNatural: 'ທຳມະຊາດ', filterZineBw: 'ຂາວດຳ Zine', filterVintage: 'ຟີມວິນເທດ',
      retakeOnce: 'ຖ່າຍໃໝ່ (1 ຄັ້ງ)', confirmPrint: 'ຢືນຢັນ ແລະ ພິມຮູບ', processing: 'ກຳລັງປະມວນຜົນຮູບ...',
      resultTitle: 'ຮູບຂອງທ່ານພ້ອມແລ້ວ!', tabPhoto: 'ຮູບພິມ A6', tabGif: 'ພາບເຄື່ອນໄຫວ GIF',
      qrBadge: 'ສະແກນຮັບໄຟລ໌ລົງມືຖື', qrHint: 'ເຊື່ອມ Wi-Fi ຮ້ານແລ້ວສະແກນເພື່ອໂຫຼດ A6, GIF ແລະ ຮູບຕົ້ນສະບັບ',
      printSending: 'ກຳລັງພິມ {n} ໃບ • ພ້ອມດາວໂຫຼດ!', printMock: 'ກຳລັງພິມ {n} ໃບ (ທົດສອບ) • ພ້ອມ!',
      printDigital: 'ພ້ອມດາວໂຫຼດແລ້ວ! (ດິຈິຕອລ)', printFailed: 'ບັນທຶກຮູບແລ້ວ ແຕ່ພິມບໍ່ສຳເລັດ',
      autoLock: 'ກັບໜ້າຫຼັກໃນ {s} ວິນາທີ', finishBtn: 'ສຳເລັດ / ກັບໜ້າຫຼັກ',
      dlSub: 'ບັນທຶກຮູບ A6, GIF ແລະ ຮູບຕົ້ນສະບັບລົງມືຖືໄດ້ທັນທີ', dlLoading: 'ກຳລັງໂຫຼດຮູບຂອງທ່ານ...',
      dlNotFound: 'ບໍ່ພົບຮອບຖ່າຍຮູບນີ້', dlNotFoundSub: 'ລິ້ງອາດບໍ່ຖືກຕ້ອງ ຫຼື ໝົດອາຍຸແລ້ວ',
      dlPhotoBtn: 'ບັນທຶກຮູບພາບ (A6)', dlGifBtn: 'ບັນທຶກພາບເຄື່ອນໄຫວ (GIF)', dlRawTitle: 'ຮູບຕົ້ນສະບັບທັງ 4 ຊ໋ອດ', dlRawBtn: 'ບັນທຶກຊ໋ອດທີ {n}'
    }
  };
  let cur = 'th';
  try { const s = localStorage.getItem('booth_lang'); if (s && DICT[s]) cur = s; } catch (_e) {}
  function t(key, vars) {
    let str = (DICT[cur] && DICT[cur][key]) || DICT.th[key] || key;
    if (vars) Object.keys(vars).forEach((k) => { str = str.replace(new RegExp('\\{' + k + '\\}', 'g'), String(vars[k])); });
    return str;
  }
  function setLang(code) { if (DICT[code]) { cur = code; try { localStorage.setItem('booth_lang', code); } catch (_e) {} } return cur; }
  global.BoothI18n = { LANGS, FLAGS, t, getLang: () => cur, setLang, getLangInfo: (c) => LANGS.find((l) => l.code === (c || cur)) || LANGS[0] };
})(window);