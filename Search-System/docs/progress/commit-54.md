# Commit 54 — หน้า Sync ราคาและ Transform เอกสาร

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ Chromium — พร้อม review
- ประเภท: Frontend
- Parent Git hash: `e28fc348e918f06c11e540d62d832cf0d7d360ab` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): add sync and document transform review screens`

## สิ่งที่เปลี่ยน

- เพิ่มแท็บ **ซิงก์ราคา** และ **แปลงเอกสาร** ใน `/console/transformation` ใช้ Console session และ API จาก Commit 51–52 แท็บเดิม Jobs และ Embeddings ยังเปิดได้
- Sync รับไฟล์ JSON หรือข้อความที่วาง แสดงราคาเดิม ราคาใหม่ และรายการที่ไม่เปลี่ยน Transform รับ Article ID และแสดงข้อมูลต้นทาง การจับคู่ฟิลด์ เอกสารเดิม/ใหม่ และฟิลด์ที่เปลี่ยน
- การแก้ input ทำให้ต้อง Preview ใหม่ ยืนยันได้เมื่อ Preview ยังไม่หมดอายุและมีรายการเปลี่ยน หลังยืนยันแสดงจำนวนที่อัปเดตและ Request ID งานสาธิตสองชนิดนี้จบในคำขอ API จึงใช้ Request ID อ้างอิงผล

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Frontend `npm run typecheck`, `npm test`, `npm run build` | ผ่าน 34/34 และ build ผ่าน |
| Backend `npm test` | ผ่าน 1,315; ข้าม 2 ชุด native opt-in |
| Chromium และ Fastify บน loopback | เลือกไฟล์สาธิต เห็นราคา 1,890 → 1,990 บาท แก้ input แล้ว Preview เดิมหายโดยไม่มีคำขอ Apply ตรวจใหม่และยืนยันได้ 1 รายการ จากนั้นเปิด Transform ดูข้อมูลต้นทางและ hash และยืนยันได้ 2 รายการ เห็นผลเดิมเมื่อกลับสลับแท็บ |
| ฟอร์มที่กรอบ 390 px | เปิดฟอร์ม Sync และ Transform ได้โดยไม่ล้นแนวนอน |

## การสาธิต

ใช้ [คู่มือ Frontend](../../frontend/README.md#transformation-sync-transform-jobs-และ-embeddings) เปิดแท็บ Sync ราคา เลือกไฟล์สาธิต ตรวจและยืนยัน จากนั้นเปิด Transform ใส่รหัสสินค้า ตรวจเอกสารที่เสนอและยืนยันแยกกัน

Chromium smoke ใช้ API routes และ session จริงกับข้อมูลจำลอง ยังไม่ได้ทดสอบกับฐานสินค้าบนเซิร์ฟเวอร์ งานถัดไปคือ Commit 55 หน้า Aliases
