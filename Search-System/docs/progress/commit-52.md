# Commit 52 — API Preview และ Apply เอกสารค้นหาสินค้าจำลอง

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่อง — พร้อม review
- ประเภท: Backend
- Parent Git hash: `002f67c3879d17ca9cf37df4571348e2ddb84fa5` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): preview and apply demo product search documents`

## สิ่งที่เปลี่ยน

- Transform API แสดงข้อมูลสินค้า `raw`, mapping, เอกสารเดิม, เอกสารใหม่ และรายการฟิลด์ที่จะเปลี่ยน Preview อ่านอย่างเดียว ส่วน Apply ยืนยันด้วย token ของ session เดิมและตรวจข้อมูลซ้ำก่อนเขียน
- Template `demo-product-v1` สร้าง keyword text และ embedding text จากข้อมูลของสินค้าจำลอง ราคาแสดงใน Preview โดยไม่เป็นส่วนหนึ่งของเอกสาร ชื่อเรียกหมวดใช้กับ keyword text โดยคงค่าในตารางหมวดเดิม
- บัญชี `search_document_transform` เขียนเฉพาะเอกสารที่เข้าเงื่อนไข ใช้ trigger ที่มีอยู่ให้เวกเตอร์เป็น stale เมื่อ embedding hash หรือ template เปลี่ยน จึงไม่ต้องให้สิทธิ์เขียนตารางเวกเตอร์หรือใช้โมเดลในขั้นนี้

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Backend `npm run typecheck`, `npm run build`, `npm test` | ผ่าน 1,314; ข้าม 2 ชุด native opt-in |
| Transform API กับ PGlite/pgvector (รวมใน Backend) | ยืนยัน Preview ไม่เขียน เขียนได้ทั้งเอกสารใหม่และเอกสารที่เปลี่ยน ยืนยันซ้ำไม่เขียนซ้ำ ราคาอย่างเดียวคงเอกสาร แก้ alias อย่างเดียวคงสถานะเวกเตอร์ และแก้เนื้อหาแล้ว trigger ตั้งเวกเตอร์เป็น stale |
| PostgreSQL native: Console + Deadline | ผ่าน 18/18 รวม Sync ราคาเดิม |
| Frontend `npm test`, Backend `npm run test:docker` | 29/29 และ 11/11 |

## สาธิตและงานถัดไป

รันชุด Transform ตาม [คู่มือ API และฐานทดสอบ](../console-document-transform.md) เพื่อดูความต่างระหว่างเปลี่ยนราคา เปลี่ยนชื่อเรียก และเปลี่ยนเนื้อหาสินค้า งานถัดไปคือ Commit 53 จัดการ aliases

ชุด 52 ทดสอบด้วยข้อมูลจำลอง
