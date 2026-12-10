# Commit 61 — เสิร์ฟหน้า Console บน Fastify

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่อง — พร้อม review
- ประเภท: Full stack / Deployment
- Parent Git hash: `544fd084bcb88cc86516d0aa5531f58903c3eb93` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): serve the built Console from Fastify`

## สิ่งที่เปลี่ยน

- Fastify เสิร์ฟ Vite build ที่ `/console/` รองรับ deep links และ redirect จาก `/console` โดยเก็บ query string ไว้ ตอบ HTML สำหรับเส้นทางหน้าเว็บเท่านั้น ไฟล์ build ที่หายและ API errors ยังคงตอบ JSON
- หน้า HTML ใช้ `no-store` ส่วน assets ที่มีแฮชใช้ `immutable` สร้าง frontend ใน Docker build stage แยกและคัดลอกเฉพาะ build ลง runtime image
- เพิ่มตัวอย่าง Caddy สำหรับ HTTPS บน loopback โดยใช้ origin เดียวกับ Console API และส่ง SSE แบบไม่รอ buffer

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Backend `npm test` และ typecheck | ผ่าน 1,326 รายการ ข้าม 2 native opt-in ตามค่าเริ่มต้น; typecheck ผ่าน |
| Frontend และ `npm run build:console` | tests 43/43 และ build ผ่าน; ไม่พบค่า credential จำลองที่ใส่ระหว่าง build ใน `frontend/dist` |
| Chromium บน Fastify build | เข้าสู่ระบบจาก `/console/logs?view=system` แล้วกลับลิงก์เดิมได้ รีโหลดได้ JS/CSS ตอบ `200` และเชื่อม SSE ได้ |
| Caddy v2.10.2 + TLS บน loopback | ตรวจ certificate ด้วย `curl`, เปิด deep link, cookie มี `Secure`/`HttpOnly`, รับ SSE `ready` ทันทีและ backend ปิด stream เมื่อ client ออก; `/api`/`/admin/api/v1` คืน JSON errors |
| Docker image build/up | ยังไม่ได้รันบน Docker Engine |

ดู [คู่มือ Compose และ HTTPS](../console-compose-local.md) การทดสอบ Browser และ Caddy ใช้ session fixture บน Fastify ชั่วคราว ไม่ใช่ deployment บนเซิร์ฟเวอร์จริง งานถัดไปคือ Commit 62: ทดสอบครบวงจรตามขอบเขต 34 ข้อ
