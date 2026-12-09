# Commit 53 — จัดการชื่อเรียกหมวดและสเปกผ่าน Console API

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL ชั่วคราว — พร้อม review
- ประเภท: Backend
- Parent Git hash: `18c52f8bb03a77c62b18e00ccc3cc17b9c9fc75f` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): manage scoped administrator aliases`

## สิ่งที่เปลี่ยน

- Migration `0012` เก็บชื่อเรียกและประวัติของผู้ดูแลแยกจาก aliases เดิม Search ใช้ข้อมูลรวมสำหรับตัวจับคู่หมวดแบบข้อความและตัวจับคู่สเปกตามหมวด
- Aliases API อ่านรายการและประวัติ เพิ่ม แก้ และปิดชื่อได้ ตรวจชื่อซ้ำตาม normalization เดียวกับ Search ใช้ version ป้องกันเขียนทับเมื่อผู้ดูแลแก้พร้อมกัน และบันทึกผู้ดำเนินการกับ Request ID
- Transform แสดงชื่อเดิมและชื่อผู้ดูแลเป็นคนละที่มา ใช้ชื่อเรียกหมวดสร้าง keyword text เท่านั้น Sync ราคาและ Transform ไม่เขียนทับชื่อเรียกและไม่มีการสร้างเวกเตอร์อัตโนมัติ

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Backend `npm run typecheck`, `npm run build`, `npm test` | ผ่าน 1,315; ข้าม 2 ชุด native opt-in |
| PGlite fixture ผ่าน Fastify | ยืนยัน CRUD, ประวัติ, ชื่อเดิมคงอยู่, หมวดค้นด้วยชื่อใหม่ได้, สเปกมีผลเฉพาะหมวดที่เลือก และ Transform แยกที่มาของชื่อเรียก |
| PostgreSQL native: Console + Deadline | ผ่าน 19/19 รวม rollback/reapply บน fixture ที่ยังไม่มี alias และตรวจว่าคำขอเพิ่มซ้ำหรือแก้ version เดียวกันพร้อมกันสำเร็จเพียงครั้งเดียว |
| Frontend `npm test`, Backend `npm run test:docker` | 29/29 และ 11/11 |

## การสาธิต

เพิ่มชื่อเรียกสเปกในหมวดหนึ่งแล้วตรวจว่าหมวดอื่นยังไม่จับคู่ด้วยชื่อนั้น จากนั้นแก้และปิดชื่อเพื่อดูประวัติใน [คู่มือ Aliases API](../console-aliases.md)

ยังไม่ได้ apply migration บนเซิร์ฟเวอร์ งานถัดไปคือ Commit 54 เชื่อมหน้า Sync และ Transform เข้ากับ API
