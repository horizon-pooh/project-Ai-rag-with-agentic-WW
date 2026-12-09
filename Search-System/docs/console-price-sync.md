# Console API สำหรับสาธิต Sync ราคา

ใช้ [ไฟล์ราคาสาธิต](../tests/fixtures/sync-price-demo.json) จากสินค้าจำลองเดิม อ่านและเขียน `products` ในแค็ตตาล็อกเดียวกับที่ Search ชี้อยู่ **เปิดเฉพาะใน development ที่ใช้ฐานทดสอบแยก** ขั้นตอนนี้เป็นสองคำขอสั้น ๆ ไม่ต้องเปิด Console worker หรือโมเดล

## API

ทั้งสองคำขอต้องมี Console session, `Origin` ตรงกับ `CONSOLE_ORIGIN` และ `X-CSRF-Token`:

| คำขอ | พฤติกรรม |
|---|---|
| `POST /admin/api/v1/sync/prices/preview` | ส่งเนื้อหา JSON ของไฟล์ตรง ๆ ได้ `changes` ซึ่งมี Article ID, Category ID, `previous_price` และ `price` รวมรายการที่ไม่เปลี่ยน พร้อม `preview_token` และ `expires_at` ขั้นนี้อ่านอย่างเดียว |
| `POST /admin/api/v1/sync/prices/apply` | ส่ง `{"preview_token":"..."}` จาก Preview ของ session เดิม สำเร็จได้ `changed` เป็นจำนวนราคาที่เปลี่ยน และ `replayed` ระบุการยืนยันซ้ำ |

Preview มีอายุ 10 นาที ใช้ได้กับ session และโปรเซส Backend ที่ออก token ถ้าฐานเปลี่ยนราคา หมวด หรือสถานะจนรายการไม่เข้าเงื่อนไขเดิม จะได้ `409 preview_conflict` และต้อง Preview ใหม่ การตรวจและอัปเดตราคาพร้อมบันทึกการยืนยันอยู่ใน transaction เดียวในฐานสินค้า เมื่อส่ง token เดิมซ้ำภายในอายุ token จะได้ผลนับเดิมโดยไม่เขียนราคาซ้ำ `400 invalid_request` หมายถึงไฟล์หรือรายการไม่ผ่านกติกา; `503 console_unavailable` หมายถึงไม่ได้เปิด Sync หรือฐานไม่พร้อม

## ตั้งค่าในฐานทดสอบ

1. เตรียมฐาน PostgreSQL **คนละ instance กับฐานที่ใช้งานจริง** ชื่อ `supabase_db_product` ให้มี RLS และสินค้าจำลองชุดเดิม ตั้ง Search Backend ให้ชี้ไปที่ฐานนี้ตาม `SEARCH_DATABASE_URL` และ `SEARCH_DATABASE_PASSWORD` เดิมของบัญชีอ่าน
2. ใช้ผู้ดูแลฐานทดสอบสร้าง login `search_price_sync` แบบไม่มี membership ของ role อื่น, ไม่มีสิทธิ์ superuser, bypass RLS, create role/database หรือ replication ให้สิทธิ์ `CONNECT` เฉพาะฐานทดสอบ แล้วตั้งรหัสผ่านส่วนตัว
3. รัน [`price-sync-demo-setup.sql`](price-sync-demo-setup.sql) บนฐานทดสอบด้วยบัญชีที่ให้สิทธิ์ใน schema และตารางสินค้าได้ ไฟล์นี้ตั้งสิทธิ์อ่านแถวสินค้าจำลองที่ `published` และ `THB`, เขียนได้เฉพาะ `price` และบันทึกการยืนยันใน `catalog_price_sync.applied_previews` ไฟล์นี้ไม่อยู่ในชุด migrations ของระบบจริง
4. รัน Backend โดยเปิด Console ตามเดิมและตั้ง `NODE_ENV=development`, `DATA_SOURCE=postgres`, `CONSOLE_PRICE_SYNC_DEMO_ENABLED=true` และ `CONSOLE_PRICE_SYNC_DATABASE_PASSWORD` ใน environment ส่วนตัวของ Backend ตัวเขียนจะใช้ endpoint ฐานสินค้าเดียวกับ Search โดยอัตโนมัติ

ตรวจขั้นตอนครบโดยไม่ต้องตั้งฐานเอง:

```bash
CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts
```

ชุดนี้สร้าง PostgreSQL ชั่วคราวและตรวจ Preview, Apply, การส่งซ้ำ, การเปลี่ยนราคาหลัง Preview และสิทธิ์ของบัญชีผ่าน Fastify และฐานจริงในเครื่อง
