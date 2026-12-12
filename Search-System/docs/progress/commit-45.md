# Commit 45 — Catalog, Hierarchy, Document และ Embedding API

- วันที่อัปเดต: 9 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL แยก — พร้อม review
- ประเภท: Backend
- Parent Git hash: `b13bb9eaf1141b2956fe9247ad2a4d581d4ccf5e` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): add read-only catalog inspection APIs`

## เป้าหมาย

ทำ Commit 45 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ให้ Products & Categories มี API อ่านสินค้า หมวด โครงสร้าง เอกสาร และสถานะ embedding โดยใช้ฐานสินค้าเดิมและ Console session

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `src/http/console-catalog.routes.ts`, `src/schemas/console-catalog.schema.ts`, `src/http/console-auth.routes.ts` | เพิ่ม GET แบบ session-authenticated แยกจาก Bearer พร้อม schema, filters และ error states | แบ่งหน้าและเปิดรายละเอียดได้ แยกผลว่างจากฐานอ่านไม่ได้ |
| `src/repositories/console-catalog.repository.ts`, `src/runtime/search-runtime.ts`, `src/app.ts` | ใช้ catalog reader ที่ตรวจ identity, read-only snapshot, guard published และขอบเขตหมวดใบเดียวกับ Search | เห็น path ต้นไม้ ยอดสินค้าตรงหมวด/รวมขอบเขต และเอกสารที่เก็บจริง |
| `migrations/0011_console_catalog_inspection.sql` | เพิ่ม SQL functions จำกัดขอบเขตสำหรับ category document และ embedding | ตรวจ model/configuration/artifact/dimension/เอกสารได้โดยไม่เปิดตารางเวกเตอร์ตรง |
| `tests/hybrid-alternatives.test.ts`, `tests/console-database-native.test.ts`, `docs/console-catalog.md` | ตรวจ pagination, visibility, role และ freshness พร้อมสัญญาสำหรับ frontend | สาธิตได้บนฐานทดสอบโดยไม่เปิดเซิร์ฟเวอร์จริง |

## ผลตรวจ

| คำสั่งหรือกรณีทดสอบ | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| `npm run typecheck`, `npm run build`, `npm test` | ผ่าน 1,310; ข้าม 2 ชุด native opt-in | Node 24, PGlite และ pgvector fixture |
| Catalog API fixture | ผ่าน: keyset, brand/price, descendant counts, draft `404`, document, freshness, migration up/down และสิทธิ์ | SQL/RLS และ pgvector fixture |
| Native Console + Deadline | ผ่าน 16/16; catalog API คืน `503` เมื่อ role ไม่ผ่าน และกลับมาอ่านได้เมื่อคืนสิทธิ์ | PostgreSQL 18.7 ชั่วคราว; native fixture ใช้ยืนยัน identity/การแยกฐาน ส่วน pgvector ทดสอบใน PGlite |
| Frontend `npm test`, Backend `npm run test:docker` | ผ่าน 22/22 และ 11/11 | Node fixtures และ Docker tooling |

## การสาธิตให้อาจารย์

รันคำสั่งใน [คู่มือ Catalog API](../console-catalog.md#สาธิตจาก-fixtures) เทียบรายการตรงหมวดกับรวมหมวดลูก ทดสอบ Article ID ที่เป็น draft แสดง `404` และชี้การเปลี่ยน `fresh` → `stale` เมื่อ template เปลี่ยน จากนั้นดูผลทดสอบ role บนฐานแยก

## งานค้างและชุดถัดไป

- ต้อง apply `0011_console_catalog_inspection` ในฐานสินค้าแยกจาก Console ก่อนเปิด category document และ embedding API บนระบบจริง รอบนี้ยังไม่ได้ deploy
- Commit 46 เชื่อมหน้า Products & Categories และหน้ารายละเอียดกับ API นี้
