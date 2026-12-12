# Commit 39 — เชื่อมหน้าภาพรวมและสถานะระบบกับ API จริง

- วันที่อัปเดต: 9 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ Chromium — พร้อม review
- ประเภท: Frontend
- Parent Git hash: `4e1b6c2c4a15f65567f60f8fddffb7f61d7eda02` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): connect overview to monitoring APIs`

## เป้าหมาย

ทำ Commit 39 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ใช้ session gate จาก Commit 36 และ Console Monitoring API จาก Commit 38 ให้ Overview แสดง readiness, ช่วงตัวชี้วัด และสถานะการเชื่อมต่อ SSE คนละส่วน

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `frontend/src/overview.tsx`, `frontend/src/app.tsx`, `frontend/src/styles.css`, `frontend/src/i18n.ts` | เปลี่ยน Overview จาก placeholder เป็นหน้าสถานะจริง เพิ่มตัวชี้วัด 60 นาที ช่วง p95 กราฟราย 5 นาที และปุ่มรีเฟรช | เห็นสถานะล่าสุดหรือ Last known/Unknown ตามการอ่านจริง รองรับ EN/TH และหน้าจอเล็ก |
| `frontend/src/console-overview-api.ts`, `frontend/src/console-auth-api.ts` | อ่านและตรวจสัญญา `/status` กับ `/metrics` ด้วย Console session เดิม แยก response ว่างจาก response อ่านไม่ได้ | ตัวเลข `0` แสดงได้เมื่อ snapshot ยืนยันว่าไม่มีรายการ |
| `frontend/src/overview-monitoring.ts`, `frontend/src/use-console-session.ts` | อ่าน snapshot เป็นรอบ, ใช้ SSE แจ้งให้อ่าน metrics ใหม่, เก็บ cursor สำหรับ reconnect และหยุด request/stream เมื่อออกจากหน้า | การ reconnect แยกจาก readiness; session ที่ API ปฏิเสธถูกตรวจซ้ำผ่าน session gate |
| `frontend/tests/overview-monitoring.test.ts`, `frontend/README.md` | เพิ่ม regression ของ snapshot, reconnect/gap, cleanup และวิธีสาธิตจากฐานทดสอบ | ตรวจพฤติกรรมเดิมและความผิดพลาดได้โดยไม่เปิดเซิร์ฟเวอร์จริง |

## ผลตรวจ

| คำสั่งหรือกรณีทดสอบ | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| Frontend `npm run typecheck`, `npm run build`, `npm test` | ผ่าน 12/12 tests | Node 24, Vite |
| Backend `npm test` | ผ่าน 1,304; ข้าม 2 ชุด native opt-in | Node fixtures, HTTP บน loopback และ PGlite |
| Chromium: login, 60-minute snapshot, SSE และความผิดพลาด | ผ่าน: metrics เปลี่ยนจาก 0 เป็น 2 คำขอ (หนึ่ง 5xx); เมื่ออ่าน metrics ไม่ได้ ป้าย Last known แสดงพร้อมค่าเดิม และเมื่อเปิดอ่านอีกครั้งอัปเดตเป็น 3; เมื่อปฏิเสธการเปิด SSE ขึ้น Reconnecting แยกจาก readiness และกลับมา Connected ได้ | Vite, Backend จริงบน loopback, mock catalog และ PostgreSQL ชั่วคราว |
| Chromium: ภาษาและขนาดหน้าจอ | ตรวจ EN/TH และกรอบ 390 / 900 / 1440 px; ไม่พบ horizontal overflow | Chromium |

## การสาธิตให้อาจารย์

เปิด `/console/overview` และเข้าสู่ระบบด้วยบัญชีทดสอบตาม [คู่มือ frontend](../../frontend/README.md#overview--system-health) ส่งคำขอ Search หรือดูรายละเอียดสินค้าจาก mock catalog จากนั้นชี้ตัวเลขและกราฟที่อัปเดตผ่าน SSE เทียบกับเวลาและสถานะ readiness ที่แสดงอีกส่วนหนึ่ง

## งานค้างและชุดถัดไป

- Worker ยังไม่มีสถานะใน API จึงแสดง Unknown และกราฟสะท้อนเฉพาะคำขอที่บันทึกสำเร็จ
- ลิงก์ System Logs เปิดหน้าที่มีอยู่ งานถัดไปคือ Commit 40 เชื่อม log API และรายละเอียดเหตุการณ์
