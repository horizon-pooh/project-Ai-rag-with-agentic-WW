# Commit 43 — เก็บ Pipeline/Ranking Trace สำหรับ Console

- วันที่อัปเดต: 9 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL แยก — พร้อม review
- ประเภท: Backend
- Parent Git hash: `9718c7c22ed722d0b1b66ab5f2bb4ca29c2f548d` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): capture search execution and ranking traces`

## เป้าหมาย

ทำ Commit 43 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ให้ Console ตรวจขั้นตอนที่รันจริง, engine/fallback, เวลา, จำนวน และหลักฐานอันดับ/เงื่อนไข `eq` ตาม Request ID เดิม โดยคงสัญญา Public Search v1

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `src/runtime/search-trace.ts`, Search handler/service/repository | วัดขั้นตอนที่รันจริง เก็บชื่อ SQL entry point, engine, fallback และหลักฐานจากผล SQL | อ่านอันดับ Keyword/Vector/RRF และการ resolve `eq` โดยไม่ต้องอนุมานจากข้อความ warning |
| `migrations-console/0005_search_execution_trace.sql`, telemetry writer และ stream | เก็บ trace ในแถว history เดิม จำกัดขนาดและจำนวน evidence; ตัด trace ออกจาก SSE | ใช้ retention/Request ID เดิม โดย feed ยังส่งข้อมูลสรุป |
| `src/http/console-auth.routes.ts`, `src/repositories/console-telemetry.repository.ts`, `src/schemas/search-trace.schema.ts` | เพิ่ม session-authenticated `GET /logs/:request_id/trace` | แยก captured, not captured, not applicable และ history ที่หาไม่พบ |
| `tests/tool-api.test.ts`, `tests/hybrid-alternatives.test.ts`, `tests/console-telemetry.test.ts`, `tests/console-database-native.test.ts` | ตรวจ evidence จาก SQL, fallback, limit, สัญญา v1 และการอ่าน trace | สาธิตบน fixture ได้โดยไม่เปิดเซิร์ฟเวอร์จริง |

## ผลตรวจ

| คำสั่งหรือกรณีทดสอบ | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| `npm run typecheck`, `npm run build`, `npm test` | ผ่าน 1,309; ข้าม 2 ชุด native opt-in | Node 24, PGlite และ HTTP fixtures |
| SQL evidence | พบ Hybrid/RRF ตามลำดับจริง และเมื่อ provider ล้มเหลวพบ keyword fallback; ผล 11 รายการเก็บ 10 พร้อมป้าย truncated; `eq` อ้าง attribute และ epsilon จาก SQL | SQL/catalog fixtures |
| Native Console + Deadline | ผ่าน 16/16; อ่าน trace ตาม Request ID ได้ แยกสถานะ capture และตรวจ session | PostgreSQL 18.7 ชั่วคราว |
| `npm run test:docker` | ผ่าน 11/11 | Docker tooling |

## การสาธิตให้อาจารย์

ใช้ [คู่มือ Console Search Trace](../console-search-trace.md#สาธิตจาก-fixture) เปรียบเทียบ Hybrid ที่ใช้ RRF จริงกับกรณี fallback แล้วชี้ `ranking_function`, `engine` และ `fallback` จาก trace เดียวกับผล Search ดูสถานะ `not_captured` ของประวัติเดิมประกอบ

## งานค้างและชุดถัดไป

- ต้อง apply migration `0005_search_execution_trace` ก่อนใช้กับฐาน Console จริง รอบนี้ยังไม่ได้ deploy
- Commit 44 เชื่อม Requests list/detail และหน้า Pipeline/Ranking กับ API นี้
