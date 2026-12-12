# Commit 49 — แท็บ Jobs และ Embeddings ในหน้า Transformation

- วันที่อัปเดต: 9 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ Chromium — พร้อม review
- ประเภท: Frontend
- Parent Git hash: `490c605479ef48f555a2e8c3c7a565a459469e39` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): add transformation jobs and embeddings views`

## สิ่งที่เปลี่ยน

- `/console/transformation` เชื่อม Jobs API ผ่าน Console session แสดงรายการ สถานะ ความคืบหน้า checkpoint, attempts และ events พร้อมแบ่งหน้า Job ID อยู่ใน URL และคงไว้เมื่อสลับแท็บหรือรีโหลด
- แท็บ Embeddings ให้ตรวจขอบเขต โปรไฟล์ และงบก่อนยืนยัน dry-run แล้วพาไปยัง Job ID ที่ API ตอบกลับ เมื่อ dry-run เสร็จและมีเอกสารเข้าเกณฑ์จึงเริ่มงานเขียนแยกได้ด้วยการยืนยันอีกครั้ง การส่งงานเขียนซ้ำจาก dry-run เดิมใช้ idempotency key เดิมของบัญชี
- ปุ่มควบคุมอิงสถานะและหมายเลข attempt ล่าสุด แสดง `cancel_requested` ระหว่างรอ worker ยืนยัน และแยก Resume ออกจาก Retry ค่า `0` แสดงตามจริง ส่วนจำนวนงานทั้งหมดที่ API ไม่ได้รายงานแสดง “ไม่ทราบ” โดยไม่คำนวณเปอร์เซ็นต์จากเพดานเอกสาร

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Frontend `npm run typecheck`, `npm test`, `npm run build` | ผ่าน 29/29 และ build ผ่าน |
| Backend `npm test` | ผ่าน 1,313; ข้าม 2 ชุด native opt-in |
| Chromium / Vite / Fastify บน loopback | ขั้นตรวจ dry-run ไม่ส่ง POST; ยืนยันแล้วได้งานเดิมหลังสลับแท็บและรีโหลด; แสดง 0 และจำนวนรวมไม่ทราบ; ยืนยันงานเขียนแล้วได้ Job ID แยก; รอ worker ack ก่อนขึ้น Cancelled |
| Chromium ที่กรอบ 390 px | เปิดรายละเอียด dry-run พร้อม hash และปุ่มงานเขียนได้โดยไม่ล้นแนวนอน |

## การสาธิตและงานถัดไป

เริ่มที่ **Transformation → Embeddings** กรอกโปรไฟล์ทดสอบ ตรวจและยืนยัน dry-run จากนั้นรีโหลดแท็บ **Jobs** เพื่อดู Job ID เดิม ดูวิธีใช้ใน [Frontend README](../../frontend/README.md#transformation-jobs-และ-embeddings)

Browser smoke ใช้ Fastify routes และ session จริงกับ store จำลอง ยังไม่ได้รันโมเดลหรือฐานสินค้าจริง งานถัดไปคือ Commit 50 สำรวจและยืนยันสัญญาของ source แบบอ่านอย่างเดียว
