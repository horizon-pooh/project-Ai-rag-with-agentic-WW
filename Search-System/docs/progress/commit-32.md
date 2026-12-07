# Commit 32 — แยกฐานและ migration สำหรับ Dev Console

- วันที่อัปเดต: 8 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL แยก — พร้อม review
- ประเภท: Backend
- Parent Git hash: `f56d632b10d778c3d77c60e0a995c39072ffac1c` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): isolate database configuration and migrations`

## เป้าหมาย

ทำเฉพาะ Commit 32 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) โดยมี Search runtime แยกจาก Commit 30 และผลตรวจ deadline จาก Commit 31 แล้ว ตั้งฐาน `search_console` ให้มี pool, บัญชี runtime, บัญชี migration และ ledger ของตัวเอง ไม่แตะฐานสินค้าเดิม

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `src/config/console-database.config.ts`, `.env.console.example`, `.env.console-migration.example` | แยก config runtime/migration กำหนด role และชื่อฐาน ตรวจ loopback/SSH tunnel และไม่รับรหัสผ่านหรือ options ใน URL | ไม่รับ DSN ของฐานสินค้า และค่าเริ่มต้นไม่เปิด Console |
| `src/database/console-postgres.ts` | เพิ่ม pool แยกและ guard ตรวจฐานจริง, session role, owner และสิทธิ์ runtime | หยุดเมื่อฐานหรือสิทธิ์ไม่ตรง; บัญชี API ไม่ได้สิทธิ์ migration |
| `src/database/migrations.ts`, `migrations-console/0001_console_schema.sql` | เพิ่ม Console schema พร้อม checksum/history และ lock แยกจาก catalog; คงพฤติกรรม runner ฝั่ง catalog | `plan` ไม่เขียนฐาน; `up` ซ้ำเป็น no-op; checksum ผิดแล้วหยุด |
| `src/scripts/migrate-console-database.ts`, `package.json` | เพิ่ม `console:db:migrate:plan` และ `console:db:migrate:up` อ่านเฉพาะไฟล์ migration ส่วนตัว | เรียกใช้งานไม่พ่วง credentials ของ Search API และไม่พิมพ์รหัสผ่าน |
| `tests/console-database.test.ts`, `tests/console-database-native.test.ts`, `docs/console-database.md` | เพิ่ม fixture, native tests และคู่มือฐานใหม่ | สาธิตการแยกจริงสองฐานโดยไม่เปิดเซิร์ฟเวอร์ของทีม |

ไม่เปลี่ยน catalog migrations `0001–0010`, Public Search API, Compose หรือ dependencies และยังไม่ได้ลงทะเบียน Console pool ใน Fastify

## ผลตรวจ

| คำสั่งหรือกรณีทดสอบ | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| `npm run typecheck` | ผ่านทั้งก่อนและหลังแก้ | เครื่องพัฒนา |
| `npm test` ก่อนแก้ | ผ่าน 1,280; ข้าม 1 | Node 24, PGlite และ fixtures |
| `npm test` หลังแก้ | ผ่าน 1,284; ข้าม 2 (ชุด native แบบ opt-in) | Node 24, PGlite และ fixtures |
| `CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts` | ผ่าน 7/7 รวมกลุ่มทดสอบ | PostgreSQL 18.7, cluster ชั่วคราวบน loopback มี 2 ฐาน |
| ชุด native ของ Commit 31 | ผ่าน 5/5 | PostgreSQL 18.7, cluster ชั่วคราวแยก |
| `npm run build`, `npm run test:docker` | build ผ่าน; tooling tests ผ่าน 11/11 | ไม่ได้เปิด Docker stack |

ชุด native ยืนยัน `plan` ไม่สร้าง schema/ledger, `up` ครั้งที่สองไม่เขียน migration ซ้ำ, runtime อ่าน ledger หรือสร้างตารางไม่ได้, identity ผิดและ checksum ถูกแก้จะหยุด และข้อมูลกับ ledger ฝั่ง catalog ยังเหมือนเดิม การปฏิเสธการเชื่อมต่อข้ามฐานเป็นผลจาก ACL ใน fixture ไม่ใช่การเปลี่ยน ACL ของฐานจริง

## การสาธิตให้อาจารย์

จาก `Search-System/` ทำตาม [คู่มือทดสอบ](../console-database.md#ทดสอบโดยไม่ใช้เซิร์ฟเวอร์จริง):

```bash
CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts
```

ชี้เคส CLI `plan` → `up` → `up` ซ้ำ และเคสที่ role ของ Console กับ catalog เข้าอีกฐานไม่ได้ ผลจริงชุดนี้ผ่าน 7/7 โดยไม่ใช้ข้อมูลสินค้าและ credentials จริง

## งานค้างและชุดถัดไป

- ยังไม่ได้สร้างฐานจริงหรือ deploy เซิร์ฟเวอร์ของทีมปิดไว้ได้
- ก่อนเปิดใช้จริง ผู้ดูแลต้องจัด credentials และตรวจ ACL ข้ามฐานบน cluster เป้าหมาย โดยไม่เปลี่ยนสิทธิ์ catalog อัตโนมัติ
- งานถัดไปคือ Commit 33 (admin plugin, login/session, CSRF และ audit)
