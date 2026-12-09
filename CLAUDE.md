# Repository guide

## โครงสร้าง

- `Line-System/` — ระบบ LINE/Python; อ่าน `Line-System/CLAUDE.md` ก่อนแก้
- `Search-System/` — ระบบค้นหา TypeScript; ดู `Search-System/README.md`
- `Callcenter-System/` — LINE OA หลายสาขา + เว็บเจ้าหน้าที่ (Python + React); ดู `Callcenter-System/README.md`
- `docs/` — เอกสารภาพรวมและการเชื่อมสองระบบ

รันคำสั่งจากโฟลเดอร์ระบบนั้น แยก dependencies, env, tests และ migrations ไม่รวมฐานข้อมูลหรือ Docker stacks โดยอัตโนมัติ

ผู้ดูแลอนุมัติให้ย้ายระบบ LINE ทั้งชุดจากรากเข้า `Line-System/` ในการจัดโครงสร้างครั้งนี้ รวมไฟล์ legacy โดยไม่เปลี่ยนเนื้อหาโค้ด กฎห้ามแก้/ลบ/ย้าย legacy ภายในระบบยังคงใช้ต่อไป

อย่า commit secret หรือแก้ไฟล์ migration ที่รันไปแล้ว งานที่ไม่ได้ commit ของผู้ใช้ต้องเก็บไว้
