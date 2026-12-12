# Console API สำหรับสาธิต Transform เอกสารสินค้า

Transform อ่านสินค้าจำลองที่เผยแพร่จากแค็ตตาล็อกเดียวกับ Search แล้วสร้างเอกสารสำหรับ keyword และ embedding เมื่อผู้ดูแลยืนยัน งานนี้ทำผ่าน API สองคำขอ ใช้ฐาน development แยกเช่นเดียวกับ [Sync ราคา](console-price-sync.md)

## API

ทั้งสองคำขอต้องมี Console session, `Origin` ตรงกับ `CONSOLE_ORIGIN` และ `X-CSRF-Token`

| คำขอ | พฤติกรรม |
|---|---|
| `POST /admin/api/v1/transform/documents/preview` | ส่ง `{"article_ids":[100000]}` โดยมี 1–10 รหัสที่ไม่ซ้ำ คืน `mapping`, `items`, `preview_token` และ `expires_at` ขั้นนี้อ่านอย่างเดียว |
| `POST /admin/api/v1/transform/documents/apply` | ส่ง `{"preview_token":"..."}` จาก session เดิม ตรวจข้อมูลซ้ำแล้วเขียนเฉพาะเอกสารที่ยังต้องเปลี่ยน คืน `changed` เป็นจำนวนเอกสารที่เขียน |

แต่ละรายการใน Preview แสดง `raw` (ข้อมูลจากแค็ตตาล็อก), `before` (เอกสารเดิมหรือ `null`), `output` (เอกสารที่สร้างจาก template), `changed_fields` และสถานะ `new`, `changed` หรือ `unchanged` ข้อความหรือข้อมูลต้นทางที่เกินขนาด 16 KB ต่อส่วนจะถูกปฏิเสธก่อน Apply

หน้า **สร้าง Search Document** ดึงรายการที่เข้าเกณฑ์จาก `GET /admin/api/v1/transform/documents/candidates` ในโหมดเดโมจะเรียก Preview/Apply ทีละชุดด้วย `only_missing: true` และ API คืน `409 preview_conflict` หากมีเอกสารที่ใช้ได้แล้ว

โหมด `product-v5-project-models` ส่งงานผ่าน `POST /admin/api/v1/jobs/document-batch` โดยระบุ `total`, `size` (สูงสุด 10 ต่อชุด) และ `Idempotency-Key` เปิด `CONSOLE_DOCUMENT_BATCH_ENABLED=true` ทั้ง API และ worker หลังลง Console migration `0010` บนฐาน `search_console` แล้ว Worker ใช้บัญชีเดิม `search_document_transform` ผ่าน `CONSOLE_DOCUMENT_TRANSFORM_DATABASE_URL` และ `CONSOLE_DOCUMENT_TRANSFORM_DATABASE_PASSWORD` ที่ mount ให้เฉพาะ role ของ worker ข้อกำหนด role และตารางประวัติอยู่ใน [สคริปต์ setup v5](product-v5-document-writer-setup.sql)

Job เอกสารยังทำต่อได้เมื่อหน้าเว็บปิดหรือรีเฟรช การกด **หยุดงาน** หยุดก่อนเริ่มชุดถัดไปและเก็บชุดที่เขียนสำเร็จแล้ว หาก worker ถูกหยุดกลางทาง คิวจะเก็บ checkpoint และตรวจใบรับงานในฐานสินค้าเมื่อทำต่อ เพื่อไม่เขียนซ้ำหลัง commit

Preview มีอายุ 10 นาทีต่อ session และโปรเซส Backend เดิม ถ้าข้อมูลที่มีผลต่อเอกสารหรือเอกสารเดิมเปลี่ยนหลัง Preview จะได้ `409 preview_conflict` และต้องตรวจใหม่ Apply ทำทั้งชุดใน transaction เดียว ถ้ายืนยันซ้ำและเอกสารทั้งหมดตรงกับผลที่อนุมัติแล้ว จะได้ `changed: 0`

## สิ่งที่รวมในเอกสาร

- Template `demo-product-v1` ใช้ชื่อไทย/อังกฤษ แบรนด์ รุ่น ซีรีส์ หมวด คำอธิบาย สเปก และฟีเจอร์เป็น `embedding_text` จัดสเปกและฟีเจอร์ตามรหัสและปรับช่องว่างให้สม่ำเสมอ ค่า `false` หรือ `0` ยังคงมีความหมาย ส่วนสเปกที่ไม่ทราบจะไม่ถูกแต่งเพิ่ม
- `keyword_text` เพิ่ม Article ID, Category ID และชื่อเรียกหมวด แสดงชื่อเดิมเป็น `catalog_category` และชื่อที่ผู้ดูแลเพิ่มผ่าน [Aliases API](console-aliases.md) แยกเป็น `administrator` ขั้นตอนนี้ไม่เขียนทับ alias
- `content_hash` คือ SHA-256 ของ UTF-8 `embedding_text` ราคาแสดงใน `raw` แต่ไม่ใช้สร้างข้อความทั้งสอง เมื่อเปลี่ยนเฉพาะราคาจะไม่มีการอัปเดตเอกสาร การแก้ alias อย่างเดียวเปลี่ยนได้เฉพาะ keyword ส่วน hash หรือ template ที่เปลี่ยนทำให้ trigger เดิมตั้งเวกเตอร์เป็น `stale` โดยไม่สร้างเวกเตอร์ใหม่

## ตั้งค่าบนฐานทดสอบ

1. ใช้ PostgreSQL instance ทดสอบแยก ชื่อฐาน `supabase_db_product` ติดตั้ง schema Catalog และ migration `0007_embedding_storage_access` ให้มี RLS และ trigger เดิม
2. สร้าง login `search_document_transform` สำหรับทดสอบและให้สิทธิ์ `CONNECT` เฉพาะฐานทดสอบ มี role เดียวที่เป็นสมาชิกคือ `catalog_search_reader`; ไม่ให้ superuser, bypass RLS, create role/database หรือ replication
3. ใช้เจ้าของฐานทดสอบรัน [`document-transform-demo-setup.sql`](document-transform-demo-setup.sql) เพื่อให้สิทธิ์เขียนเฉพาะคอลัมน์เอกสารของสินค้าจำลองที่เผยแพร่ สคริปต์นี้อยู่นอกชุด migrations ของระบบจริง
4. รัน Backend โดยเปิด Console และตั้ง `NODE_ENV=development`, `DATA_SOURCE=postgres`, `CONSOLE_DOCUMENT_TRANSFORM_DEMO_ENABLED=true` และ `CONSOLE_DOCUMENT_TRANSFORM_DATABASE_PASSWORD` ใน environment ของ Backend บัญชีเขียนจะใช้ endpoint เดียวกับ `SEARCH_DATABASE_URL`

ตรวจ flow ด้วยข้อมูลทดสอบ: `node --import tsx --test tests/console-document-transform.test.ts` จาก `Search-System/` ชุดนี้ใช้ pgvector fixture และ trigger จริงจาก migration `0007` ใน PGlite โดยไม่ต้องเปิดโมเดล
