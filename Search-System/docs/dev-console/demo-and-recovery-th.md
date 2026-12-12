# คู่มือสาธิตและกู้คืน Search Dev Console

## เปิดเดโมในเครื่อง

จาก `Search-System/` ใช้ Node.js 24 และ PostgreSQL 18 ที่มี `initdb`, `pg_ctl` ใน `PATH` และติดตั้งส่วนขยาย `vector`, `pg_trgm`, `pgcrypto` ให้พอร์ต `3192` ว่าง:

```bash
npm ci
npm --prefix frontend ci
npm run build:console
npm run console:e2e:fixture
```

เมื่อ terminal แสดง `console_fixture_ready` เปิด URL ที่ระบุ (`http://127.0.0.1:3192/console/`) แล้วเข้าสู่ระบบด้วย `console-e2e` / `console-e2e-fixture-only` บัญชีนี้ใช้เฉพาะ fixture ตัว fixture สร้างทั้งฐานสินค้าและฐาน Console ใหม่ ใช้ Fastify และ worker จริงบน loopback ส่วน tokenizer และ embedding ใช้ HTTP fixture

เก็บ terminal ไว้ดู `pid`, `priceFile`, `modelId`, `configurationHash` และ `artifact` กด `Ctrl+C` เมื่อจบเพื่อปิดโปรเซสและลบฐานชั่วคราว ตัว fixture หยุดเองหลัง 20 นาที การเริ่มใหม่จะได้ข้อมูลตั้งต้นใหม่ หากต้องการเก็บฐาน ให้สำรองก่อนหยุด fixture

สำหรับฐานทดสอบที่เก็บข้อมูลข้ามรอบ ให้ใช้ [คู่มือฐาน Console](../console-database.md), [การสร้างบัญชีแรก](../console-auth.md) และ [Compose/HTTPS ในเครื่อง](../console-compose-local.md) ตามลำดับ ใช้ config แยกตาม role และ origin เดียวตลอดรอบ ผลตรวจของ Compose รอบนี้อยู่ที่ `docker compose config` ส่วน Browser E2E ใช้โปรเซสบน host

## ลำดับสาธิต (ประมาณ 8–10 นาที)

| ขั้น | ทำใน Console | สิ่งที่ชี้ให้เห็น |
|---:|---|---|
| 1 | เปิด **Overview & System Health** สลับภาษาไทย/อังกฤษ | Catalog DB, Console DB และ provider แสดง readiness แยกกัน; live feed แสดง `Connected`; สถิตินับ Public Search API ส่วน Playground ดูใน Requests |
| 2 | เปิด **Playground** วาง JSON ด้านล่างแล้วส่ง ตาม Request ID ไป **Requests → Pipeline/Ranking → System Logs** | `hybrid-v2`, คะแนน keyword/vector, RRF และหลักฐาน `eq`; Request ID เดียวกันในประวัติและ Logs |
| 3 | เปิด **Products & Categories** เลือกหมวด `TV0108` แล้วเปิด Article `100000` | ตัวกรองหมวดคงอยู่เมื่อกลับรายการ; แท็บ Embedding status แสดงโมเดล มิติ และสถานะเอกสาร |
| 4 | เปิด **Transformation → Sync** ใช้ไฟล์จาก `priceFile` แล้ว Preview และ Confirm | `100000`: `20000.00 → 20100.00`; `100001` ราคาเดิม; เปลี่ยนราคาหนึ่งรายการโดย hash และเวกเตอร์เดิมยังใช้ได้ |
| 5 | เปิด **Aliases** เลือกหมวด `TV0108` เพิ่ม `OLED fixture display` จากนั้น **Transformation → Transform** เลือก `100000`, Preview และ Confirm | alias เป็นของหมวดนี้; preview ใช้ `demo-product-v1` และเพิ่ม alias เฉพาะ keyword text; output เอกสารใหม่ทำให้เวกเตอร์เป็น `stale` |
| 6 | เปิด **Transformation → Embeddings** เลือก Products ใส่ model ID, configuration hash และ artifact SHA-256 จาก terminal ยืนยัน dry-run ดู Job Details แล้วเลือก **Review write job → Confirm and queue write** | dry-run รายงานจำนวนเอกสาร/โทเคนและไม่เขียนเวกเตอร์; write เป็นอีก job ID มี attempts/checkpoint; เปิด `100000` อีกครั้งเพื่อดู `Fresh` |
| 7 | เปิด **Configuration → Embedding & Cache** สร้าง draft เปลี่ยน query cache TTL เป็น `42000` ms แล้วไป **Versions & Activation → Validate draft → Review activation → Confirm activation** | Active, Draft, Effective และ Pending แยกกัน เวอร์ชันใหม่เป็น Active เมื่อ API และ worker ตอบรับครบ |

```json
{
  "version": "1",
  "filters": {
    "category_ids": ["TV0108"],
    "specs": [{"attribute_id": "AT0048", "op": "eq", "value": 55, "unit": "inch"}]
  },
  "query": "OLED",
  "semantic_query": "OLED for films"
}
```

**สาธิตการกู้คิว:** ก่อนส่ง dry-run ใช้ `kill -USR1 <pid จาก fixture>` แล้วรอ `Fixture worker stopped` งานควรค้าง `Queued` จากนั้นส่งสัญญาณเดิมอีกครั้ง ดู job ID เดิมเปลี่ยนเป็น `Completed` โดยไม่ต้องส่งใหม่ สำหรับงานที่ค้างระหว่างประมวลผล หลักฐานการกู้จาก lease/checkpoint อยู่ใน [ผล native ของ Commit 62](../progress/commit-62.md)

**สาธิต session ถูกเพิกถอน:** ขณะเปิด Review activation ใช้ `kill -USR2 <pid จาก fixture>` แล้วเข้าสู่ระบบใหม่ ควรกลับ `?tab=versions` โดยไม่มี activation ที่ส่งเอง ให้เปิด Review และยืนยันอีกครั้งหากต้องการเปิดใช้ค่า

## สำรองและกู้คืนบนฐานทดสอบ

ตัวอย่างต่อไปนี้ใช้ PostgreSQL custom-format dumps สองไฟล์ จัดทำเป็นคู่จากช่วงที่หยุด API, worker และผู้เขียนรายอื่นแล้ว เพื่อให้สถานะทั้งสองฐานอ้างจุดเดียวกัน `pg_dump` แต่ละคำสั่งทำ snapshot ได้เฉพาะฐานของตัวเอง หากซ้อมกับ fixture ให้หยุด worker ด้วย `SIGUSR1` และหยุดส่งคำขอทั้งหมดก่อน dump โดยให้ fixture ยังทำงานอยู่

### สำรอง

1. บันทึก Git hash, เวอร์ชัน PostgreSQL/extensions, เวลา UTC และจำนวนแถวตัวอย่างที่จะเทียบหลัง restore เก็บ config รุ่นเดียวกันไว้ในที่เก็บส่วนตัวแยกจาก dump
2. ตั้ง libpq service ของต้นทางชื่อ `demo_source_console` และ `demo_source_catalog` ให้ `dbname` เป็น `search_console` และ `supabase_db_product` ตามลำดับ ใช้บัญชีดูแลฐานทดสอบที่อ่านข้อมูลได้ครบและเก็บรหัสผ่านใน password file (`0600`) นอก repo หากใช้ fixture โดยตรง ให้ชี้ service ไปที่ Unix socket directory เดียวกับ `priceFile`, อ่าน port จากบรรทัดที่ 4 ของ `postgres/postmaster.pid` ใน directory นั้น และใช้ `console_fixture_root` เฉพาะกับ cluster ชั่วคราวนี้
3. ตรวจปลายทางด้วย `\conninfo` และสร้าง archive นอก repo:

   ```bash
   psql -X --dbname=service=demo_source_console -c '\conninfo'
   psql -X --dbname=service=demo_source_catalog -c '\conninfo'
   umask 077
   backup_dir="$(mktemp -d "${TMPDIR:-/tmp}/search-console-backup.XXXXXX")"
   pg_dump --format=custom --dbname=service=demo_source_console --file="$backup_dir/search_console.dump"
   pg_dump --format=custom --dbname=service=demo_source_catalog --file="$backup_dir/supabase_db_product.dump"
   pg_restore --list "$backup_dir/search_console.dump"
   pg_restore --list "$backup_dir/supabase_db_product.dump"
   ```

   ตรวจ exit status ของทุกคำสั่งก่อนนำชุดสำรองไปใช้ `--list` ตรวจว่าอ่านสารบัญได้ การยืนยันว่ากู้ได้ต้อง restore จริง Dump ของ Console มี password hashes, session hashes, audit และประวัติ ให้จำกัดผู้เข้าถึงและใช้ที่จัดเก็บส่วนตัวที่ได้รับอนุญาตก่อนย้ายออกจาก directory ชั่วคราว

### กู้คืน

1. สร้าง **cluster ทดสอบแยกที่ว่าง** ติดตั้ง binaries ของ extensions ให้ตรงรุ่น แล้วเตรียม roles/สมาชิก role, owners และ database-level grants ให้ตรงต้นทาง บัญชี runtime/worker ใช้รหัสใหม่แยกกัน `pg_dump` รายฐานไม่ได้สร้าง roles ให้ ใช้ [คู่มือฐาน Console](../console-database.md#เตรียมฐานใหม่) เฉพาะขั้นสร้าง role และฐาน รักษา DB names เดิมและสร้างฐานว่างทั้งสองก่อนกู้คืน **ยังไม่รัน migrations หรือ seed ในฐานปลายทาง** ใช้บัญชี DBA สำหรับ restore เพื่อคง ownership/ACL จาก archive
2. ตั้ง service `demo_restore_console` และ `demo_restore_catalog` ให้ชี้ไปยังฐานว่างใน cluster ปลายทาง ตรวจ host/port/DB name และ `system_identifier` ด้วย `SELECT system_identifier FROM pg_control_system();` จากบัญชี DBA ทั้งสองฝั่งให้แน่ใจว่าเป็นคนละ cluster:

   ```bash
   psql -X --dbname=service=demo_restore_console -c '\conninfo'
   psql -X --dbname=service=demo_restore_catalog -c '\conninfo'
   pg_restore --exit-on-error --single-transaction --dbname=service=demo_restore_console "$backup_dir/search_console.dump"
   pg_restore --exit-on-error --single-transaction --dbname=service=demo_restore_catalog "$backup_dir/supabase_db_product.dump"
   ```

   แต่ละฐานกู้คืนใน transaction ของตัวเอง เริ่มบริการเมื่อผ่านครบทั้งคู่เท่านั้น หากฐานใดล้มเหลว ให้เก็บ error และกลับมาซ้อมในฐานทดสอบว่างคู่ใหม่หลังแก้สาเหตุ
3. ชี้ migration config ไปฐานที่กู้ แล้วรัน `npm run console:db:migrate:plan` ต้องได้ `pending: []` สำหรับชุดรุ่นเดียวกัน เทียบ `console_migrations.checksums` และ `search_migrations.pgmigrations` กับค่าที่จดไว้ ตรวจบทบาทและสิทธิ์ข้ามฐาน รวมถึงสถานะ `pending` ของ Configuration และงาน `queued`/`running` ก่อนเริ่ม worker บนฐานที่กู้มา ประสาน DBA เพื่อเพิกถอน sessions ที่มากับ snapshot ก่อนให้ผู้ใช้เข้าระบบใหม่
4. เปิด API ด้วย config ของฐานที่กู้และบัญชี runtime จริง ตรวจ `/health` และ `/ready` ตามโหมด จากนั้นทดสอบ login ใหม่, Public Search, alias, ราคา, draft และ job ID ตัวอย่าง เมื่ออนุมัติให้เปิด worker ให้ติดตามงานค้างและยืนยันผลด้วยงาน `verification` ตาม [คู่มือ Jobs](../console-jobs.md)

## ย้อนรุ่นให้ตรงกับสิ่งที่ต้องแก้

| สิ่งที่ต้องย้อน | วิธี |
|---|---|
| ค่า Configuration | ใน **Versions & Activation** เลือกเวอร์ชันเดิมและ **Restore as draft** จากนั้นตรวจ diff, Validate และ Confirm รอ API/worker acknowledgement; หากเปลี่ยน pool size ให้ restart API ตามขั้นตอนที่หน้า Console ระบุ |
| โค้ดของ API/worker | หยุดชุดปัจจุบัน เก็บฐานไว้ เลือก build/tag และ config ที่ซ้อมแล้วว่าเข้ากับ schema เดิม เริ่มชุดเดิมและทำ smoke test ตามข้อ 4 ข้างบน ใช้ [ขั้นตอน Compose rollback](../console-compose-local.md#4-หยุดหรือย้อนรุ่น) เมื่อติดตั้งด้วย Compose บันทึก hash ของทั้งสองรุ่นไว้ |
| ข้อมูลหรือ schema | กู้ dump ทั้งคู่ไปยัง cluster แยกตามขั้นตอนข้างบนเพื่อเทียบข้อมูลก่อนชี้บริการ การย้อน snapshot จะไม่รวมข้อมูลใหม่ที่เกิดหลังจุดสำรอง ให้ผู้ดูแลตัดสินใจเรื่องข้อมูลส่วนต่างและอนุมัติการสลับปลายทาง ไม่มี Console migration `down` |

ผลซ้อมและขอบเขตที่ตรวจจริงอยู่ใน [Commit 63](../progress/commit-63.md) ส่วนหลักฐาน Browser และรายการ 34 ข้ออยู่ใน [Commit 62](../progress/commit-62.md)
