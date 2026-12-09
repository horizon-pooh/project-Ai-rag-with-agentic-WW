# Console Jobs API และ worker

งานเก็บในฐาน `search_console` ผ่าน migration `0006_durable_jobs` และใช้ worker แยกโปรเซส งานชนิด `verification` ในชุดนี้ใช้ตรวจว่าระบบ claim และบันทึก checkpoint ได้โดยไม่อ่านหรือแก้ catalog ส่วนตัวรัน Embedding จะเพิ่มใน Commit 48

## API

เส้นทางในตารางอยู่ใต้ `/admin/api/v1` ทุกคำขอต้องมี Console session และ POST ตรวจ `Origin` กับ `X-CSRF-Token` ก่อน parse body

| คำขอ | พฤติกรรม |
|---|---|
| `POST /jobs` | ส่ง `{"kind":"verification","scope":"products"}` (หรือ `categories`) และ header `Idempotency-Key` ความยาว 1–80 ตัว (`A–Z`, `a–z`, `0–9`, `_`, `-`) ได้ `201` สำหรับงานใหม่ |
| `GET /jobs` | รายการเรียงใหม่ไปเก่าด้วย `after=next_after`; `limit` 1–50 ค่าเริ่มต้น 25 |
| `GET /jobs/:id` | งาน, 50 attempts ล่าสุด, events เรียงใหม่ไปเก่า และ `next_event_before` ใช้กับ `before`; `limit` จำกัดจำนวน events 1–50 |
| `POST /jobs/:id/cancel` | ขอหยุดงาน `queued` หรือ `running`; คืน `cancel_requested` จน worker ยืนยัน |
| `POST /jobs/:id/resume` | เปลี่ยน `interrupted` เป็น `queued` ใช้ checkpoint เดิม |
| `POST /jobs/:id/retry` | เปลี่ยน `failed` เป็น `queued` ใช้ checkpoint เดิม |

ส่ง POST ควบคุมด้วย `{"attempt": <ค่า attempt ที่อ่านล่าสุด>}`; หมายเลขเริ่มที่ 0 ก่อน claim เมื่อ attempt หรือสถานะไม่ตรงจะได้ `409 job_conflict` เพื่อไม่ให้คำสั่งเก่ากระทบ attempt ใหม่ การ submit ซ้ำด้วย key เดิมของบัญชีเดิมและรายละเอียดเดิมคืน `200` พร้อม Job ID เดิม; เปลี่ยน kind/scope กับ key เดิมได้ `409`

## การ claim และ recovery

- สามารถคิวงานขอบเขตเดียวกันได้หลายรายการ แต่มี lease ทำงานพร้อมกันได้หนึ่งงานต่อ `products` หรือ `categories` ทั้งระบบ ใช้ขอบเขตกว้างระดับ entity เพื่อไม่ให้หมวดที่ทับซ้อนทำงานคู่กัน
- worker ต่อ lease อายุ 15 วินาทีทุกประมาณ 3 วินาที การ checkpoint และปิด attempt ต้องตรง lease และยังไม่หมดอายุ เมื่อ worker รอบถัดไปพบ lease หมดอายุ จะเก็บ attempt เป็น `interrupted` พร้อม `lease_expired` และเก็บ checkpoint ผู้ดูแลเลือก Resume เอง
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
node --env-file=.env.console-worker.local --import tsx src/scripts/run-console-worker.ts
# หรือ npm run console:worker เมื่อโหลดตัวแปรจาก environment ไว้แล้ว
```

ทดสอบการส่งซ้ำ การชน scope การหยุดระหว่างทำงาน และ resume จาก checkpoint ด้วย `CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts` ซึ่งใช้ cluster ชั่วคราว
