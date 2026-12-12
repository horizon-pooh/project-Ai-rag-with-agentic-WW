# Commit 44 — หน้า Requests พร้อม Pipeline และ Ranking

- วันที่อัปเดต: 9 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ Chromium — พร้อม review
- ประเภท: Frontend
- Parent Git hash: `438aa71bfa0485e9b8b7a95c2c81ef6884bc1909` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): connect request history and ranking views`

## เป้าหมาย

ทำ Commit 44 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ให้ Requests อ่านประวัติและ trace จริง เชื่อม Overview → Logs → Requests และ Playground ด้วย Request ID เดียวกัน

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `frontend/src/requests.tsx`, `frontend/src/system-logs.tsx`, `frontend/src/log-inspector.tsx`, `frontend/src/console-logs-api.ts` | ใช้รายการประวัติและตัวกรองร่วมกัน เพิ่มลิงก์และเก็บรายการที่เลือก/แท็บใน URL | เปิดคำขอเดิมจาก Logs หรือจาก deep link ได้ |
| `frontend/src/console-trace-api.ts`, `frontend/src/request-trace-view.tsx` | ตรวจ Request ID และ schema ที่ใช้แสดงผล; แสดงสถานะ capture, เวลา, อันดับ และ `eq` | แยก `0` จากไม่มีข้อมูล; เห็นเมื่อ trace ถูกตัดหรือไม่เกี่ยวข้อง |
| `frontend/src/app.tsx`, `frontend/src/playground.tsx`, `frontend/src/console-playground-api.ts` | เชื่อมผล Playground มายัง Requests และเปิดประวัติกลับเป็น draft | คืน JSON ล่าสุดของบัญชีเดิมในแท็บเมื่อ ID ตรง; ถ้าไม่มีต้นฉบับจะแจ้งและเปิด JSON เริ่มต้นโดยไม่ส่งเอง |
| `frontend/src/i18n.ts`, `frontend/src/styles.css`, `frontend/tests/console-trace.test.ts` | เพิ่มข้อความไทย/อังกฤษ ตารางสำหรับจอแคบ และ regression | อ่านหน้าบนมือถือและตรวจการจับคู่ ID/สถานะ API ได้ |

## ผลตรวจ

| คำสั่งหรือกรณีทดสอบ | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| Frontend `npm test`, `npm run typecheck`, `npm run build` | ผ่าน 22/22 และ build ผ่าน | Node 24, Vite |
| Backend `npm test` | ผ่าน 1,309; ข้าม 2 ชุด native opt-in | Node fixtures, HTTP loopback และ PGlite |
| Chromium: Overview → Logs → Requests | Request ID ตรงกัน; Pipeline, Ranking และ `eq` อ่านได้จาก fixture; แยก Not captured กับ Not applicable | Fastify และ PostgreSQL ชั่วคราว บันทึก trace ตัวอย่าง |
| Chromium: draft และจอแคบ | เปิดจากประวัติที่ไม่มี JSON เดิมได้ starter; เปิดคำขอ Playground ล่าสุดได้ JSON เดิม โดยไม่มี POST เพิ่ม; กรอบ 390 px ไม่ล้นแนวนอน | Chromium และ Backend บน loopback |

## การสาธิตให้อาจารย์

จาก Overview เลือกเหตุการณ์ล่าสุด เปิดรายละเอียดคำขอใน Logs แล้วสลับ Pipeline และ Ranking เปรียบเทียบ Request ID และค่า `eq` จากนั้นเปิดเป็นฉบับร่างใน Playground ตาม [คู่มือ frontend](../../frontend/README.md#requests)

## งานค้างและชุดถัดไป

- ประวัติฝั่ง Backend ไม่เก็บ JSON ดิบ เบราว์เซอร์คืนต้นฉบับได้เฉพาะคำขอ Playground ล่าสุดที่ยังอยู่ในแท็บและบัญชีเดิม
- Commit 45 เพิ่ม API สำหรับตรวจ catalog, หมวดหมู่ เอกสารค้นหา และ embeddings
