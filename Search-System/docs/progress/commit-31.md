# Commit 31 — จำกัดเวลาคำขอค้นหาและยกเลิกงานที่ค้าง

- วันที่อัปเดต: 8 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL แยก — พร้อม review
- ประเภท: Backend
- Parent Git hash: `b9eaf3e96807ece8d05be2b59a975c41667c3bb1` (Commit 30 บน `feature/search-dev-console`)
- ชื่อ commit: `feat(search): enforce request deadlines and cancellation`

## เป้าหมาย

ทำเฉพาะ Commit 31 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ต่อยอด runtime และ Public Search plugin จาก Commit 30 คำขอใช้ deadline เดียวตั้งแต่เริ่ม handler หลังผ่าน auth/ตรวจ request จนได้ผลจาก DB, โมเดล และ cache โดยไม่ใช้ `requestTimeout` ของ Fastify เป็นหลักฐานว่าหยุดงานได้

ทั้ง `POST /api/search` และ `GET /api/products/:article_id` ใช้งบ **14 วินาที** เพื่อเหลือเวลาก่อน socket idle timeout 15 วินาที ถ้าเต็มเวลาและ caller ยังเชื่อมอยู่จะได้รับ `503 search_unavailable` ตาม JSON v1 พร้อม request ID เดิม ไม่กลายเป็น `no_matches` และไม่เริ่ม keyword fallback หลัง deadline

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `src/runtime/search-deadline.ts`, `src/http/search-execution.ts`, `src/http/tool-api.routes.ts`, `src/app.ts` | ใช้เวลาแบบ monotonic และส่ง `AbortSignal` จาก HTTP; ยกเลิกเมื่อ response socket ปิดก่อนส่งเสร็จ | Search/รายละเอียดตอบ `503` ตาม contract เมื่อเต็มเวลา; เมื่อ caller ตัดการเชื่อมต่อจะไม่พยายามส่ง response เพิ่ม |
| `src/services/tool-api.service.ts`, `src/repositories/postgres-catalog.repository.ts`, `src/types/catalog-read.types.ts` | ส่ง execution เดียวผ่าน service และทุกขั้นอ่าน catalog; คง snapshot แบบ read-only และไม่ถือ connection ระหว่างรอโมเดล | ขั้นถัดไปใช้งบที่เหลือ ไม่เริ่มนับใหม่ |
| `src/database/catalog-transaction.ts`, `src/config/database.config.ts` | จำกัด `statement_timeout` ด้วยงบที่เหลือและเพดานเดิม 10 วินาที ตรวจ disconnect ใน PostgreSQL ทุก 100 ms ทิ้ง connection เมื่อ deadline/disconnect ยกเลิกงาน และคืน checkout ที่มาช้าโดยไม่รัน SQL | SQL ไม่เดินต่อจนครบเวลาตามปกติเมื่อ caller disconnect; pool ยังรับงานใหม่ได้ |
| `src/services/category-semantic.service.ts`, `src/services/product-hybrid.service.ts`, `src/services/category-selector.service.ts`, `src/repositories/category-resolution.repository.ts` | ให้ query ผ่าน client ที่คุมงบและส่งสัญญาณไปยัง model/cache คง fallback เดิมเมื่อโมเดลไม่พร้อมแต่คำขอยังมีเวลา | ยกเลิกเฉพาะ waiter ของคำขอนั้น งาน embedding ยังทำต่อถ้ามี waiter อื่น |
| `tests/search-deadline-native.test.ts`, `tests/query-cache-integration.test.ts` | ตรวจ driver/SQL และ HTTP จริงบน cluster แยก; เพิ่ม regression ของ model timeout และ shared cache | ยืนยันพฤติกรรมทั้งขั้น SQL และโมเดลโดยไม่ใช้ข้อมูลหรือ credentials จริง |

ไม่ได้เพิ่ม readiness, Console database, migrations, dependencies หรือเปลี่ยน JSON schema

## ผลตรวจ

| คำสั่ง/กรณี | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| `npm test` ก่อนแก้ | ผ่าน 1,278/1,278 | Commit 30, Node 24 + fixtures |
| `npm run typecheck`, `npm run build` หลังแก้ | ผ่านทั้งคู่ | เครื่องพัฒนา |
| `npm test` หลังแก้ | ผ่าน 1,280; ข้าม 1 (ชุด native แบบ opt-in) | Node 24, PGlite และตัวจำลอง |
| `SEARCH_DEADLINE_TEST_NATIVE=1 node --import tsx --test tests/search-deadline-native.test.ts` | ผ่าน 5/5 รวมกลุ่มทดสอบ | Node 24 `pg`, PostgreSQL 18.7 บน macOS, cluster ชั่วคราวบน TCP loopback |
| `npm run test:docker` | ผ่าน 11/11 | Docker tooling tests ไม่ได้เปิด Docker stack |

Native tests ตรวจ SQL สองขั้นโดยใช้งบ HTTP รวม 700 ms และได้ v1 `503` ก่อน SQL `pg_sleep(4)` จะจบตามปกติ อีกกรณีตัด HTTP socket ระหว่าง `pg_sleep(6)` แล้วตรวจ `pg_stat_activity` ว่า SQL หยุดภายในกรอบ 2 วินาที โดยไม่รอ SQL จบตามกำหนด connection นั้นไม่ได้ถูกนำกลับมาใช้ และคำขอถัดไปผ่าน ส่วน statement timeout ปกติ `ROLLBACK` แล้วใช้ PID เดิมได้

## การสาธิตให้อาจารย์

จาก `Search-System/` รันตาม [คู่มือ PostgreSQL แยก](../native-embedding-tests.md#deadline-ของ-search-api):

```bash
SEARCH_DEADLINE_TEST_NATIVE=1 node --import tsx --test tests/search-deadline-native.test.ts
node --import tsx --test tests/query-cache-integration.test.ts
```

ชี้ให้ดู `503` ตามสัญญาเดิม การตรวจ SQL หลังตัด HTTP connection และเคสที่ waiter ยกเลิกแล้วคำค้นอีกคำยังได้ผล hybrid

## งานค้างและชุดถัดไป

- ยังไม่ตรวจ latency ที่เพิ่มจากการตั้ง SQL timeout ก่อนแต่ละ statement บน SSH tunnel/production หรือบนเซิร์ฟเวอร์จริง และยังไม่ได้ deploy
- งบนี้เริ่มหลัง auth และ parsing ของ Fastify ไม่ใช่เวลารับ upload; PostgreSQL ตรวจ socket บน OS ที่รองรับ โดยมี statement timeout เป็นขอบเขตฝั่งฐานด้วย
- รอ review ก่อนรวมเข้า `main` ยังไม่เริ่ม Commit 32 (Console database/pool/ledger แยก) และ readiness ยังอยู่ Commit 35
