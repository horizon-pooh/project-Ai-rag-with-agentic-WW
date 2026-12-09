# ฐานข้อมูลแยกสำหรับ Dev Console

ฐาน `search_console` แยกจาก `supabase_db_product` ตั้งแต่ Commit 32 ส่วน Commit 33 เพิ่ม [Console Auth API](console-auth.md) แบบ opt-in ฝั่ง Public Search ยังรันได้โดยไม่ต้องมีฐานหรือ credentials ของ Console เมื่อไม่เปิด Console

| ขอบเขต | บัญชี | สิทธิ์ |
|---|---|---|
| Console migration | `search_console_migrator` | เจ้าของฐาน `search_console`, schema และ migration ledger ไม่ใช่ superuser |
| Console runtime | `search_console_api` | `CONNECT` ฐาน Console และ `USAGE` schema `search_console`; migration ของแต่ละฟีเจอร์ grant สิทธิ์บน object เท่าที่จำเป็น |
| Console worker | `search_console_worker` | `CONNECT` ฐาน Console และสิทธิ์เฉพาะตารางงานตาม migration `0006`; ไม่มีสิทธิ์ดู session, รหัสผ่าน หรือ ledger |
| Product catalog | `search_api` และบัญชีเดิม | ใช้ฐานและ ledger เดิม ไม่แชร์ credentials หรือ role กับ Console |

## เตรียมฐานใหม่

ตัวอย่างนี้สำหรับ **สร้างฐาน Console ใหม่** ด้วยบัญชีดูแล PostgreSQL หลังได้รับอนุญาต รันผ่าน `psql` และตั้งรหัสผ่านของแต่ละบัญชีแยกกันเมื่อระบบถาม อย่าใส่รหัสในคำสั่งหรือ Git:

```sql
CREATE ROLE search_console_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE search_console_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE search_console_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\password search_console_migrator
\password search_console_api
\password search_console_worker
CREATE DATABASE search_console OWNER search_console_migrator;
REVOKE ALL ON DATABASE search_console FROM PUBLIC;
GRANT CONNECT ON DATABASE search_console TO search_console_api, search_console_worker;
\connect search_console
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
```

ห้ามเพิ่มสมาชิก role ให้บัญชีเหล่านี้ และห้าม grant สิทธิ์ดูหรือแก้ Console ledger ให้ runtime/worker ถ้ามีฐาน Console อยู่แล้ว ให้เพิ่มเฉพาะ role `search_console_worker`, ตั้งรหัส และ grant `CONNECT` ก่อน apply `0006` แยกการเชื่อมต่อด้วย ACL ตามนโยบายของผู้ดูแลด้วย: หาก catalog บน cluster เดียวกันยังให้ `CONNECT` แก่ `PUBLIC` ให้ผู้ดูแลตรวจและวางแผนจำกัดการเชื่อมต่อข้ามฐานโดยรักษาสิทธิ์ผู้ใช้งานเดิม **migration นี้ไม่เปลี่ยน ACL, schema หรือข้อมูลฝั่ง catalog**

## ตั้งค่าและรัน migration

รันจาก `Search-System/` ด้วย dependencies สำหรับพัฒนา (`npm ci` รวม dev dependencies) ไม่รันจาก container runtime ของ API:

1. สร้าง `.env.console-migration.local` จาก [ตัวอย่าง](../.env.console-migration.example) ตั้ง `chmod 600` แล้วใส่ข้อมูลเฉพาะบัญชี migration ไม่ใช้ `.env` ของ API หรือ `.env.migration.local` ของ catalog
2. ใช้ PostgreSQL ผ่าน loopback หรือ SSH tunnel รหัสผ่านอยู่ในตัวแปรแยก ไม่ฝังใน URL
3. ตรวจแผน อ่านผล แล้วค่อย apply:

   ```bash
   npm run console:db:migrate:plan
   npm run console:db:migrate:up
   npm run console:db:migrate:plan
   ```

บนฐานใหม่ `plan` แสดง migration ทั้งหมดที่ค้างโดยไม่สร้าง schema หรือ ledger; หลัง `up` ครั้งแรก `pending` จะว่าง และ `up` รอบต่อไปจะไม่ทำซ้ำ ไม่มีคำสั่ง `down` สำหรับ Console ส่วนการเก็บประวัติและตัวชี้วัดต้องใช้ `0003_search_telemetry` ตาม [คู่มือ telemetry](search-telemetry.md)

ไฟล์ใน `migrations-console/` ใช้ `console_migrations.checksums` และ `console_migrations.pgmigrations` ไม่แก้ไฟล์ที่ถูกบันทึก checksum แล้ว ให้เพิ่ม migration ใหม่ ล็อก migration ของ Console ใช้ key แยกจาก catalog

## เตรียม config ฝั่ง runtime

[`.env.console.example`](../.env.console.example) แสดงตัวแปรของ runtime เท่านั้น ค่าเริ่มต้น `CONSOLE_DATABASE_ENABLED=false` เมื่อเปิด ระบบจะตรวจ identity ก่อนใช้ connection ทำงาน และตรวจ schema ใน readiness โปรเซสเริ่มได้แม้ฐาน Console ยังไม่พร้อม และปิด pool ของ Console แยกจาก pool สินค้า ดู [ขั้นตอน bootstrap และเปิด API](console-auth.md)

## ทดสอบโดยไม่ใช้เซิร์ฟเวอร์จริง

บนเครื่องที่มี PostgreSQL 18, `initdb` และ `pg_ctl` ใน `PATH`:

```bash
CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts
```

ชุดนี้สร้าง cluster ชั่วคราวบน loopback พร้อมฐาน Console และ catalog จำลอง ไม่อ่าน credentials จริง ตรวจ CLI, การรันซ้ำ, checksum, role/ฐานผิด, การปฏิเสธการเชื่อมต่อข้ามฐานตาม ACL ของ fixture และยืนยันข้อมูลฝั่ง catalog ไม่เปลี่ยน
