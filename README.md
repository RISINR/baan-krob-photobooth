# บ้านกรอบ อาร์ต แอนด์ เฟรม — Studio v2 Photo Booth

ระบบตู้ถ่ายภาพสตรีทอาร์ตแบบออฟไลน์ (Local-First) สำหรับร้าน **บ้านกรอบ อาร์ต แอนด์ เฟรม** ออกแบบสไตล์ Studio Photo Booth (Photoism / Life4Cut) ทำงานครบจบในวง Wi-Fi ร้านโดยไม่พึ่งพาคลาวด์

---

## 1. ความสามารถหลัก (Studio v2)

- **ขั้นตอนถ่ายภาพ 5 สเตจ (Photoism Flow):**
  1. **STANDBY:** หน้าจอโปสเตอร์รอลูกค้า พร้อมปุ่มเปลี่ยนภาษาที่มุมขวาบน
  2. **FRAME:** เลือกกรอบรูป PNG (`4 ช่อง A6` หรือ `สตริปคู่ 2x6`) ก่อนถ่าย
  3. **CAPTURE:** กล้องเต็มจอพร้อมเส้นกะกรอบ รองรับ **2 โหมด**:
     - `6-pick-4` (ค่าเริ่มต้น): ถ่าย 6 ช็อต แล้วไปเลือก 4 ช็อตที่ชอบที่สุด
     - `4-direct`: ถ่าย 4 ช็อตตรง (มีปุ่มถ่ายใหม่ 1 ครั้ง)
  4. **SELECT_FILTER:** สตูดิโอจำลองภาพจริงบน `<canvas>` สลับฟิลเตอร์ (`Natural`, `Zine B&W`, `Vintage`) และสลับลำดับ 4 ช็อตได้แบบเรียลไทม์ก่อนกดพิมพ์
  5. **RESULT:** แสดงภาพพิมพ์ A6 / ภาพเคลื่อนไหว GIF + QR Code ดาวน์โหลดผ่าน Wi-Fi + นับถอยหลังกลับหน้าแรกอัตโนมัติ
- **รองรับ 4 ภาษา (Multi-language):** `ไทย (TH)`, `English (EN)`, `中文 (ZH)`, `ລາວ (LO)` ทั้งหน้าจอ Kiosk และหน้าดาวน์โหลดมือถือ
- **3 ธีมสตูดิโอปรับสดจากหน้าแอดมิน:** `Studio Darkroom` (`darkroom`), `Gallery Minimal` (`gallery`), `Street Zine` (`zine`)
- **Admin 4 แท็บ (`/admin`):** ควบคุมตู้, **จัดการเครื่องพิมพ์ + ทดสอบพิมพ์ A6 (Calibration) + สั่งพิมพ์ซ้ำ (Retry)**, จัดการกรอบรูป PNG (ตรวจจับช่องโปร่งใสอัตโนมัติ), และแกลเลอรีพร้อมสถิติประจำวัน

---

## 2. การติดตั้งและรันใช้งาน (Quick Start)

### ความต้องการระบบ
- **Node.js 18+** (แนะนำ Node.js 20 LTS)
- **Google Chrome** หรือ **Microsoft Edge / Chromium** สำหรับโหมด Kiosk

### รันด้วยคำสั่งเดียว
- **Windows:** ดับเบิลคลิก `start-booth.bat`
- **Linux:**
  ```bash
  chmod +x start-booth.sh
  ./start-booth.sh
  ```
สคริปต์จะตรวจสอบ Node.js, รัน `npm install` (ถ้ายังไม่มี `node_modules`), สร้างกรอบรูปเริ่มต้นใน `data/frames/` (ถ้ายังว่าง), เปิดเซิร์ฟเวอร์พอร์ต `3000`, แสดงลิงก์ LAN `/admin` และเปิด Chrome/Edge ในโหมด `--kiosk`

### รันแบบ Manual & ทดสอบ
```bash
npm install
npm run generate-frames
npm start
```
- ตู้ลูกค้า (Kiosk): `http://localhost:3000` (โหมดจำลองกล้องโดยไม่ต่อเว็บแคม: `http://localhost:3000/?demo=1`)
- แผงควบคุมพนักงาน (Admin): `http://localhost:3000/admin` (PIN เริ่มต้น: `1234`)
- ชุดทดสอบระบบ: `npm test`

---

## 3. การตั้งค่า (`config.json` & Environment Variables)

```json
{
  "port": 3000,
  "hostIp": "",
  "adminPin": "1234",
  "autoLockSeconds": 45,
  "idleTimeoutSeconds": 180,
  "printMode": "mock",
  "printerName": "",
  "theme": "darkroom",
  "captureMode": "6-pick-4",
  "shopName": "บ้านกรอบ อาร์ต แอนด์ เฟรม",
  "eventName": "February Street Art Event"
}
```
สามารถระบุผ่าน Env Vars ได้: `PORT`, `HOST_IP`, `ADMIN_PIN`, `AUTO_LOCK_SECONDS` (15–120), `IDLE_TIMEOUT_SECONDS` (30–1800), `PRINT_MODE` (`mock` | `live`), `PRINTER_NAME`, `THEME` (`darkroom` | `gallery` | `zine`), `CAPTURE_MODE` (`6-pick-4` | `4-direct`), `DATA_DIR`, `CONFIG_PATH`

---

## 4. Wi-Fi LAN, เครื่องพิมพ์ A6 และ Calibration

- **Wi-Fi LAN & Firewall:** ต่อคอมพิวเตอร์ตู้และมือถือให้อยู่ใน Wi-Fi เดียวกัน หากมือถือเข้า `/admin` หรือสแกน QR ไม่ได้ ให้เปิดพอร์ต 3000 บน Windows PowerShell (Admin):
  ```powershell
  New-NetFirewallRule -DisplayName "BaanKrob PhotoBooth Port 3000" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow
  ```
- **จัดการเครื่องพิมพ์ & ทดสอบ A6 Calibration:**
  1. เข้า `/admin` → แท็บ **เครื่องพิมพ์** → กด **รีเฟรชรายชื่อ** เพื่อเลือกเครื่องพิมพ์จาก Windows/CUPS แล้วกด **บันทึกเครื่องพิมพ์**
  2. ตั้งค่ากระดาษในไดรเวอร์เป็น **A6 (105 × 148 mm)**, Borderless, 300 DPI
  3. กด **ทดสอบพิมพ์ A6 (Calibration)** เพื่อพิมพ์แผ่นเช็กขอบตัด 4 ช่อง และเส้นแบ่ง `2x6` (`x = 620`)
  4. หากกระดาษติดหรือเครื่องพิมพ์ออฟไลน์ ระบบจะยังบันทึกภาพและให้ลูกค้าสแกน QR ได้ตามปกติ พร้อมบันทึกงานไว้ใน **ประวัติการพิมพ์** ให้กด **พิมพ์ใหม่** ได้ทันที

---

## 5. อัปเกรดฮาร์ดแวร์ & ออกแบบกรอบ PNG

- **DSLR (Canon 800D) + HDMI Capture Card:** เปิด Clean HDMI + AC Dummy Battery เบราว์เซอร์จะเห็น Capture Card เป็น USB Webcam ใน `getUserMedia` ทันที
- **ปุ่ม Arcade USB:** แมปสวิตช์เป็นคีย์ `Space` หรือ `Enter` เพื่อกดเริ่มถ่ายได้ทันที
- **สเปกไฟล์กรอบรูป PNG ประจำสัปดาห์:**
  - ขนาด **`1240 × 1748` px**, **300 DPI**, ไฟล์ **RGBA PNG พื้นหลังโปร่งใส** (เจาะช่องรูปเป็น `Alpha = 0` เท่านั้น; ระบบตรวจสอบช่องโปร่งใสและแจ้งเตือนอัตโนมัติเมื่ออัปโหลด)
  - **`4-grid`:** ช่องขนาด `542 × 660` ที่ `(60,172)`, `(638,172)`, `(60,868)`, `(638,868)`
  - **`dual-strip` (ตัดที่ `x=620`):** ช่องขนาด `540 × 344` ซ้าย `x=40` / ขวา `x=660` ที่ `y = 96, 464, 832, 1200`

---

## 6. การอัปโหลดโค้ดขึ้น GitHub (GitHub Push)

ไฟล์ `.gitignore` ถูกตั้งค่าให้ไม่รวม `node_modules/` และข้อมูลรูปถ่ายชั่วคราว (`data/sessions/`, `data/db.json`) เรียบร้อยแล้ว สามารถเชื่อมและส่งโค้ดขึ้น GitHub ได้ด้วย 2 คำสั่งนี้:

```bash
git remote add origin <URL>
git push -u origin main
```
