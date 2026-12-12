# Commit 55 — หน้า Aliases สำหรับหมวดและสเปก

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ Chromium — พร้อม review
- ประเภท: Frontend
- Parent Git hash: `5573b4c2ac8010a0b930fbf8a11be01bf3624a61` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): add scoped alias management screens`

## สิ่งที่เปลี่ยน

- หน้า **ชื่อเรียก** ใช้ Aliases API และรับขอบเขตหมวดหรือหมวดพร้อมสเปกใน URL เปิดตรงได้จากรายละเอียด Products & Categories
- แสดงชื่อเดิมแยกเป็นแบบอ่านอย่างเดียว ส่วนชื่อที่ผู้ดูแลเพิ่มดูสถานะ เพิ่ม แก้ ปิดใช้งาน และเปิดประวัติได้
- ถ้าชื่อซ้ำหรือ version เปลี่ยนระหว่างแก้ ข้อความที่พิมพ์จะยังอยู่ เมื่อ version เปลี่ยน หน้าจอแสดงค่าล่าสุดและต้องยืนยันเลือก version นั้นก่อนส่งใหม่ การบันทึก Aliases ไม่เรียก Transform หรือ Embedding

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Frontend `npm run typecheck`, `npm test`, `npm run build` | ผ่าน 38/38 และ build ผ่าน |
| Backend `npm test` | ผ่าน 1,315; ข้าม 2 ชุด native opt-in |
| Chromium และ Fastify routes บน loopback | เปิดจากหมวด `PT0101` และเปลี่ยนเป็น scope `AT0048` ได้ ทดสอบชื่อซ้ำและแก้พร้อมกันสองแท็บแล้ว draft ยังอยู่ เลือก version ล่าสุดก่อนแก้ บันทึก ปิดใช้งาน และอ่าน audit ได้ ชื่อเดิมยังอยู่ |
| Chromium ที่กรอบ 390 px | รายการชื่อเรียกไม่ล้นแนวนอน |

## การสาธิต

เริ่มจากรายละเอียดหมวดหรือกรอกขอบเขตจากหน้า **ชื่อเรียก** เพิ่มชื่อใหม่ แล้วลองส่งชื่อเดิมซ้ำเพื่อดูการคงฉบับร่าง แก้ชื่อและปิดใช้งาน จากนั้นเปิดประวัติ ดู [คู่มือ Frontend](../../frontend/README.md#aliases) และ [การตั้งค่า Aliases API](../console-aliases.md)

Browser smoke ใช้ข้อมูลจำลองและไม่ได้แก้ฐานบนเซิร์ฟเวอร์ งานถัดไปคือ Commit 56: Configuration API
