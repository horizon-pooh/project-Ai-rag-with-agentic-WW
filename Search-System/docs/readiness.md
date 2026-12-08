# Liveness และ readiness ของ Search-System

| เส้นทาง | สิทธิ์ | ความหมาย |
|---|---|---|
| `GET /health` | ไม่ต้องล็อกอิน | `200` เมื่อ HTTP process ตอบได้ รูปแบบเดิม ไม่ตรวจ dependency |
| `GET /ready` | ไม่ต้องล็อกอิน | `200 ready` เมื่อ Search API เปิดและ probe ฐานสินค้า/SQL function หลักผ่าน; `503 not_ready` เมื่อปิด, กำลังตรวจ หรือ probe ไม่ผ่าน ไม่เปิดเผยรายละเอียดฐาน |
| `GET /admin/api/v1/readiness` | Console session ที่ยังใช้งานได้ | `200` พร้อม `version`, `request_id`, `status` (`ready`, `checking`, `degraded`) และ `dependencies` (`catalog`, `console`, `embedding`) |

แต่ละ dependency มี `status` (`ready`, `checking`, `unavailable`, `disabled`) และ `checked_at` (UTC ISO timestamp หรือ `null` ถ้ายังไม่มีผล) หาก `unavailable` มี `reason` แบบจำกัดค่า (`identity_invalid`, `schema_unavailable`, `check_failed`) ไม่มีรายละเอียด error, URL, token หรือข้อมูลสินค้า หากฐาน Console ไม่พร้อมจนยืนยัน session ไม่ได้ API ฝั่งแอดมินตอบ `503 console_unavailable`; ไม่มีช่องทางข้ามการล็อกอิน

Probe เริ่มเมื่อเรียก endpoint และรวมคำขอซ้ำระหว่างตรวจ ฐานใช้ผลล่าสุดอย่างน้อย 5 วินาที โมเดล 15 วินาที ก่อนให้คำขอถัดไปเริ่มตรวจใหม่ ระหว่าง refresh แสดงเวลาของผลล่าสุดได้อีกไม่เกิน 10 วินาที หากยังไม่จบจะแสดง `checking` ขั้นแรกบนโปรเซสใหม่อาจเห็น `checking` หรือ `503` จน probe จบ ไม่มีงาน polling ฝั่งเซิร์ฟเวอร์เมื่อไม่มีผู้เรียก

`/ready` ตรวจเฉพาะทางค้นหา keyword เมื่อโมเดลไม่พร้อม ระบบค้นหายังเลือก fallback ตามเดิม Probe โมเดลทำ query embedding หนึ่งครั้งด้วยข้อความทดสอบคงที่และตรวจ output ตาม profile ไม่ตรวจ coverage ของข้อมูลทุกหมวดหรือยืนยันการลงทะเบียนโมเดลใน catalog แยก ใช้ `server:check` เป็นการตรวจ deployment สำหรับ health, registry และ embedding จริง

Startup ตรวจ config แบบ fail-fast แต่ไม่บังคับให้ทั้งสองฐานหรือโมเดลตอบก่อน bind HTTP งาน catalog/Console ตรวจ identity ของ connection จริงก่อนใช้ข้อมูล และทิ้ง connection ที่ตรวจไม่ผ่าน เมื่อ dependency กลับมา คำขอและ probe ใหม่ทำงานได้โดยไม่ restart การเปลี่ยน config หรือ credentials ต้องเปิดโปรเซสใหม่

Compose ไม่ใช้ `service_healthy` ของ embedding เป็นเงื่อนไขเริ่ม API ส่วน healthcheck ของ API ยังคงใช้ `/health` ไม่มีการเปลี่ยนวิธี mount credentials ของ Console หรือ deploy ในรอบนี้
