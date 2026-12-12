# Console Jobs API และ worker

งานเก็บในฐาน `search_console` ผ่าน migrations `0006_durable_jobs` และ `0007_embedding_job_options` งาน `verification` ใช้ตรวจคิวโดยไม่เข้าฐานสินค้า ส่วนงาน `embedding` ใช้ backfill runner เดิม

## API

เส้นทางในตารางอยู่ใต้ `/admin/api/v1` ทุกคำขอต้องมี Console session และ POST ตรวจ `Origin` กับ `X-CSRF-Token` ก่อน parse body

| คำขอ | พฤติกรรม |
|---|---|
| `POST /jobs` | รับ `kind` เป็น `verification` หรือ `embedding` และ `scope` เป็น `products` หรือ `categories` ใช้ header `Idempotency-Key` ความยาว 1–80 ตัว (`A–Z`, `a–z`, `0–9`, `_`, `-`) ได้ `201` สำหรับงานใหม่ |
| `POST /jobs/document-batch`, `POST /jobs/embedding-batch` | รับ `total` (1–100,000) และ `size` (1–10) กับ `Idempotency-Key` สร้างคิวทั้งรอบสำหรับสินค้าบน v5 ต้องมี Console migration `0010` |
| `GET /jobs/batch-activity` | คืนงานที่กำลังรันหรือรอคิวล่าสุดของแต่ละประเภท หากไม่มีจึงคืนงานล่าสุดที่จบแล้ว |
| `GET /jobs` | รายการเรียงใหม่ไปเก่าด้วย `after=next_after`; `limit` 1–50 ค่าเริ่มต้น 25 |
| `GET /jobs/:id` | งาน, 50 attempts ล่าสุด, events เรียงใหม่ไปเก่า และ `next_event_before` ใช้กับ `before`; `limit` จำกัดจำนวน events 1–50 |
| `POST /jobs/:id/cancel` | ขอหยุดงาน `queued` หรือ `running`; คืน `cancel_requested` จน worker ยืนยัน |
| `POST /jobs/:id/resume` | เปลี่ยน `interrupted` เป็น `queued` ใช้ checkpoint เดิม |
| `POST /jobs/:id/retry` | เปลี่ยน `failed` เป็น `queued` ใช้ checkpoint เดิม |

ส่ง POST ควบคุมด้วย `{"attempt": <ค่า attempt ที่อ่านล่าสุด>}`; หมายเลขเริ่มที่ 0 ก่อน claim เมื่อ attempt หรือสถานะไม่ตรงจะได้ `409 job_conflict` ยกเว้นปุ่มหยุดงานแบบชุด ซึ่งยังหยุดงาน ID เดิมได้หาก worker เพิ่งรับคิวหรือเริ่มทำต่อ การ submit ซ้ำด้วย key เดิมของบัญชีเดิมและรายละเอียดเดิมคืน `200` พร้อม Job ID เดิม; เปลี่ยน kind/scope กับ key เดิมได้ `409`

### งาน Embedding

ส่ง `kind: "embedding"`, `scope` และ `options` ที่มีครบทุกฟิลด์:

| ฟิลด์ | ค่า |
|---|---|
| `mode` | `dry_run` นับเอกสารและ tokenize โดยไม่เขียนตารางเวกเตอร์; `write` ขอสร้างเวกเตอร์ |
| `model_id`, `configuration_hash`, `artifact_sha256` | Model ID `EM` + ตัวเลข 4 หลัก และค่า SHA-256 hex ตัวพิมพ์เล็ก 64 ตัวที่ตรงกับ worker และ active model |
| `max_documents`, `max_tokens`, `max_seconds` | จำนวนเต็ม 1–1,000 เอกสาร, 1–1,000,000 โทเคน, 1–3,600 วินาที |

Dry-run และ write ใช้ Job ID และ idempotency key แยกกัน การเปลี่ยน options กับ key เดิมได้ `409` ทั้งคู่เลือกเอกสารที่ backfill ได้ ณ เวลารัน; scope `products` อ่านเฉพาะสินค้าที่ published

หน้า **สร้าง Embedding** ส่งทั้งรอบผ่าน `POST /jobs/embedding-batch` โดย API ตรึงโปรไฟล์ที่ Search ใช้ปัจจุบัน และ worker เลือกเฉพาะเอกสาร `product-v5-project-models` Worker ตรวจ hash และจำนวนโทเคนก่อนเขียนแต่ละรายการ แล้วบันทึกจำนวนที่เขียนแล้วและที่ไม่ผ่าน ระบบทำชุดถัดไปโดยไม่ต้องเปิดหน้าเว็บ ประวัติแสดงหนึ่งแถวต่อรอบและอ่านงานเขียนรุ่นเก่าได้

API ที่ใช้ตรวจรายการเฉพาะยังรองรับ `POST /jobs/product-preview` และ `POST /jobs/:id/write-reviewed-products` สำหรับงานแบบตรวจแล้วค่อยเขียน

เปิดปุ่มเลือกงานนี้ด้วย `CONSOLE_EMBEDDING_ENABLED=true` ทั้งฝั่ง Console API และ worker ตามสิทธิ์ของแต่ละบริการ การอ่านแค็ตตาล็อกและเรียกโมเดลเพื่อค้นหาอย่างเดียวไม่เปิดการเขียนเวกเตอร์

`checkpoint` แสดง cursor (`after`), `progress`, deadline และเหตุผลที่จบรอบ (`stopped`) งบเอกสารและโทเคนสะสมข้าม attempts; เวลานับจาก attempt แรกและรวมเวลาหยุดระหว่าง attempts คำสั่งฐานข้อมูลที่เริ่มไปแล้วอาจจบหลัง deadline ตาม statement timeout ของ connection

ก่อนเขียน worker บันทึกงบและเอกสารที่กำลังทำ (`pending`) เมื่อ Resume หรือ Retry ถ้าเวกเตอร์ที่ commit แล้วตรงกับ source hash, template และ active profile จะนับเป็น `ready` โดยไม่เรียกโมเดลซ้ำ ถ้ายืนยันไม่ได้จะนับ `unconfirmed` และทำเอกสารถัดไปโดยคงงบที่ใช้ไป งานใหม่สามารถเลือกเอกสารที่ยังเข้าหลักเกณฑ์ backfill ได้

## การ claim และ recovery

- สามารถคิวงานขอบเขตเดียวกันได้หลายรายการ แต่มี lease ทำงานพร้อมกันได้หนึ่งงานต่อ `products` หรือ `categories` ทั้งระบบ ใช้ขอบเขตกว้างระดับ entity เพื่อไม่ให้หมวดที่ทับซ้อนทำงานคู่กัน
- worker ต่อ lease อายุ 15 วินาทีทุกประมาณ 3 วินาที การ checkpoint และปิด attempt ต้องตรง lease และยังไม่หมดอายุ งานเอกสารและ Embedding แบบชุดจะเข้าคิวทำต่อจาก checkpoint หลัง worker หยุดหรือ lease หมดอายุ (สูงสุด 5 attempts ก่อนต้องกดทำต่อเอง) งานชนิดเดิมยังใช้ Resume จากผู้ดูแล
- งานที่ขอยกเลิกขณะรันส่ง abort signal ให้ handler; เปลี่ยนเป็น `cancelled` หลัง handler หยุดและ worker ยืนยัน งานที่ยังไม่เริ่มหรือ lease หมดแล้วให้ worker ที่เก็บกวาดยืนยัน ระหว่างนี้ API แสดง `cancel_requested` แม้ปิดหน้าจอ
- การเปลี่ยนสถานะ, attempt และ event commit ใน transaction เดียวกัน Checkpoint จำกัด JSON ที่ serialize แล้ว 4 KiB; handler ต้องเก็บเฉพาะข้อมูล progress ที่แสดงใน Console ได้ ไม่ใส่ credentials การทำ side effect ในฐานอื่นต้องออกแบบ idempotency/hash guard ใน adapter เอง
- API เปิดอ่านประวัติแบบแบ่งหน้า ชุดนี้ยังไม่มีแผนล้างประวัติอัตโนมัติหรือ SSE สำหรับ jobs

## รันบนฐาน Console ทดสอบ

เตรียม role และ migration ตาม [คู่มือฐาน Console](console-database.md) ตั้งค่า runtime API ตามเดิม และใช้ไฟล์ส่วนตัวของ worker ที่มีเฉพาะตัวแปรต่อไปนี้:

```dotenv
CONSOLE_WORKER_DATABASE_URL=postgresql://search_console_worker@127.0.0.1:5432/search_console
CONSOLE_WORKER_DATABASE_PASSWORD=
```

จาก `Search-System/`:

```bash
npm run console:worker
# หรือ npm run console:worker เมื่อโหลดตัวแปรจาก environment ไว้แล้ว
```

ถ้าจะให้ worker รับ `embedding` ให้ตั้ง `CONSOLE_EMBEDDING_ENABLED=true` พร้อม profile และค่าฐาน worker ทั้งสองชุดใน `.env` ใช้บัญชี `embedding_worker` สำหรับฐานสินค้า และ `search_console_worker` สำหรับคิว หากไม่มี worker ที่เปิด Embedding งานชนิดนี้จะคงอยู่ในสถานะ `queued`

ทดสอบการส่งซ้ำ การชน scope การหยุดระหว่างทำงาน และ resume จาก checkpoint ด้วย `CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts` ซึ่งใช้ cluster ชั่วคราว

ทดสอบ dry-run, budget, source hash และกรณีเวกเตอร์ commit ก่อน checkpoint ด้วย `node --import tsx --test tests/embedding-backfill.test.ts` ซึ่งใช้ catalog fixture และ provider จำลอง
