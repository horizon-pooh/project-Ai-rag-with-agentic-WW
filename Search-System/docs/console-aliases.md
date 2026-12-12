# Console API จัดการชื่อเรียก

ชื่อเรียกของผู้ดูแลอยู่แยกจาก aliases เดิมในแค็ตตาล็อก ชื่อเดิมแสดงเป็น `legacy` แบบอ่านอย่างเดียว เพราะฐานเดิมไม่ได้ระบุที่มารายชื่อ ส่วนรายการใหม่แสดงเป็น `administrator` การปิดใช้งานคงประวัติไว้และนำชื่อออกจากการจับคู่

## ขอบเขตและกติกา

- **หมวด:** ระบุ `category_id` และ `attribute_id: null` ชื่อที่ใช้งานอยู่ต้องไม่ซ้ำกับชื่อหรือชื่อเรียกของหมวดอื่นใน resolver เดียวกัน
- **สเปก:** ระบุคู่ `category_id` + `attribute_id` ที่มีอยู่จริง ชื่อเรียกซ้ำในคนละหมวดได้ แต่ใช้ชื่อเดียวชี้หลายสเปกในหมวดเดียวกันไม่ได้
- ตรวจตัวพิมพ์และช่องว่างด้วย `catalog_search.normalize_label` เดียวกับ Search และไม่ใช้รหัสรูปแบบ Category ID เป็นชื่อเรียก
- Search ใช้ชื่อเดิมร่วมกับชื่อที่ผู้ดูแลเปิดใช้งานในตัวจับคู่หมวดแบบข้อความและตัวจับคู่สเปกตามหมวด ไม่เปลี่ยนการค้นด้วย ID โดยตรง
- Sync ราคาและ Transform ไม่แก้ตาราง aliases ใน Transform ครั้งถัดไป ชื่อเรียกหมวดที่ผู้ดูแลเปิดใช้งานจะแสดงที่มาแยกและเข้าเฉพาะ keyword text การแก้ชื่อเรียกไม่สั่ง Transform หรือสร้าง embedding อัตโนมัติ

## วิธีเรียก API

ใช้ Console session ทุกคำขอ; `POST` ต้องส่ง `Origin` ให้ตรงกับ Console และ `X-CSRF-Token` ของ session

| คำขอ | การใช้งาน |
|---|---|
| `GET /admin/api/v1/aliases?category_id=TV0108` | อ่านข้อมูลเป้าหมาย ชื่อเดิม และรายการผู้ดูแล เพิ่ม `attribute_id=AT0048` เพื่ออ่านเฉพาะสเปก ใช้ `next_after` เป็น `after` เพื่ออ่านหน้าต่อไป |
| `POST /admin/api/v1/aliases` | เพิ่ม เช่น `{"category_id":"TV0108","attribute_id":null,"label":"ชื่อเรียกใหม่"}` |
| `POST /admin/api/v1/aliases/:id/edit` | ส่ง `{"version":1,"label":"ชื่อที่แก้"}` โดยใช้ version ล่าสุด |
| `POST /admin/api/v1/aliases/:id/deactivate` | ส่ง `{"version":2}` เพื่อปิดชื่อโดยเก็บประวัติไว้ |
| `GET /admin/api/v1/aliases/:id/events` | อ่านประวัติย้อนหลังพร้อมผู้ดำเนินการและ Request ID ใช้ `next_before` เป็น `before` เพื่ออ่านหน้าต่อไป |

การเพิ่ม แก้ และปิดชื่อเก็บประวัติพร้อมข้อมูลใน transaction เดียว ชื่อซ้ำหรือ version ไม่ตรงได้ `409 alias_conflict` ให้โหลดสถานะล่าสุดก่อนแก้ `404 not_found` ใช้เมื่อไม่พบเป้าหมายหรือ alias

## เตรียมฐานสาธิต

บน PostgreSQL instance ทดสอบแยก ให้ apply catalog migration `0012_administrator_aliases` ด้วยเครื่องมือ migration เดิม เจ้าของฐานสร้าง login `search_alias_admin` ให้เป็นสมาชิกเฉพาะ `catalog_search_reader` มีสิทธิ์ `CONNECT` ฐานทดสอบ และรัน [`alias-demo-setup.sql`](alias-demo-setup.sql) เพื่อให้เขียนเฉพาะรายการผู้ดูแลและประวัติ จากนั้นเปิด Console ในโหมด `development` ด้วย `CONSOLE_ALIASES_DEMO_ENABLED=true` และ `CONSOLE_ALIASES_DATABASE_PASSWORD` ตัวเขียนใช้ฐานเดียวกับ `SEARCH_DATABASE_URL`

ตรวจในเครื่องด้วย `node --import tsx --test tests/console-document-transform.test.ts` หรือเปิดชุด PostgreSQL native ด้วย `CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts`
