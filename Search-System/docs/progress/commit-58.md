# Commit 58 — หน้า Configuration หกแท็บ

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ Chromium — พร้อม review
- ประเภท: Frontend
- Parent Git hash: `94a2baeda3be17f4fae851b92b3248b9a733fe8c` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): add configuration review and activation workspace`

## สิ่งที่เปลี่ยน

- เชื่อมหน้า Configuration เข้ากับ Console session และ API จริงครบหกแท็บพร้อมข้อความไทย/อังกฤษ URL เปิดแท็บตรงได้และคงแท็บไว้หลังเข้าสู่ระบบ
- แยกเวอร์ชันที่เปิดใช้ ค่าที่ API ใช้จริง ฉบับร่าง และเวอร์ชันที่รอ แสดงการยืนยันของ API/Worker แยกกัน ข้อมูล credential แสดงเฉพาะสถานะ
- แก้ขนาด pool, TTL และจำนวนรายการแคชได้ เก็บการแก้ไขที่ยังไม่บันทึกเมื่อสลับแท็บ และให้ตรวจ diff/validate ก่อนทบทวนและยืนยันเวอร์ชันกับวิธีเปิดใช้ การแก้ฉบับร่างทำให้ต้องตรวจใหม่
- ดูประวัติเวอร์ชันและเรียกคืนเป็นฉบับร่างได้ การเปิด review, restore และการกลับจากหน้าเข้าสู่ระบบไม่ส่งคำขอเปิดใช้ให้เอง

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Frontend `npm run typecheck`, `npm test`, `npm run build` | ผ่าน 43/43, typecheck และ build ผ่าน |
| Backend `npm test` | ผ่าน 1,316 รายการ ข้าม 2 native opt-in ตามค่าเริ่มต้น |
| Chromium + Fastify + PostgreSQL ชั่วคราวบน loopback | เปิดครบหกแท็บ; ตรวจค่าผิดช่วง และแก้แล้วต้อง validate ใหม่; เพิกถอน session ระหว่าง review แล้วกลับแท็บเดิมโดยไม่ส่ง activation; หลังยืนยันเห็น API ใช้เวอร์ชันใหม่แต่ยังรอ Worker; เมื่อยืนยันครบจึงเปลี่ยน active; restore แล้วต้อง validate ใหม่ |
| Chromium ภาษาอังกฤษและกรอบ 390 px | แสดงชื่อแท็บอังกฤษครบและหน้าแคชไม่ล้นแนวนอน |

## การสาธิต

เปิด [หน้า Configuration ตามคู่มือ Frontend](../../frontend/README.md#configuration) แล้วเปลี่ยน TTL ในแท็บ **Embedding และแคช** เปิด **เวอร์ชันและการเปิดใช้** เพื่อตรวจ diff และยืนยัน จากนั้นดูสถานะ API/Worker และลองเรียกคืนค่าตั้งต้นเป็นฉบับร่าง Chromium ใช้ฐานชั่วคราวและเรียกการยืนยันผ่านบัญชี worker ของ fixture ไม่มีการ deploy งานถัดไปคือ Commit 59: ขยายการประเมินคุณภาพการค้นหา
