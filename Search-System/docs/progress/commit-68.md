# Commit 68 — คิวจัดการข้อมูลและสถานะระบบค้นหาจริง

- Parent: `5e38a349840b4c67496411bb5e0aa7a4eb6fc55d`
- ชื่อ commit: `feat(console): run durable batches and monitor public search`

Search Document และ Embedding แบบชุดส่งเข้าคิวบนเซิร์ฟเวอร์ครั้งเดียว เห็นสถานะจากทั้งสามหน้าจัดการข้อมูลและกดหยุดได้ หน้าโหลดครั้งแรกใช้ Skeleton และประวัติเดิมยังเปิดได้ งาน Embedding ใช้โปรไฟล์ของ Search และเอกสาร `product-v5-project-models`

Search พอร์ต `3100` เขียนข้อมูลคำขอที่ผ่านการยืนยันตัวตนผ่านบัญชี telemetry เฉพาะ หน้าคำขอ บันทึกระบบ และสถิติอ่านข้อมูลจากฐาน Console ส่วน Overview ตรวจความพร้อมของ Search และแสดง heartbeat ของ worker

## ผลตรวจ

- Backend ผ่าน 1,332 / ข้าม 2 opt-in, Frontend 43/43, Docker helper 11/11, typecheck และ Console build ผ่าน
- ทดสอบกับ PostgreSQL จำลอง: Embedding สองชุดเสร็จหลังปิดหน้าเว็บ; ตรวจการหยุดจากภาพรวมและ Skeleton ทั้งสามหน้า
- ตรวจว่า Request ID จาก Search ที่แยกจาก Console ปรากฏในบันทึก รายละเอียด และสถิติ และ heartbeat สลับเป็นไม่พร้อมเมื่อหยุด worker แล้วกลับมาพร้อมเมื่อเริ่มใหม่

ก่อนอัปเดตจริงให้เตรียม `search_telemetry_writer` และลง Console migration `0011_monitoring` ตาม [คู่มือ Arcane](../arcane-deploy-th.md) แล้วใช้ images จาก CI ของ commit นี้สำหรับ Search, Console API และ worker
