# Commit 30 — แยก Public Search API และจัด runtime ร่วม

- วันที่อัปเดต: 8 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่อง — พร้อม review
- ประเภท: Backend
- Parent Git hash: `a1763ed489133d9b481a4c835efeefb1a46301f1` (`origin/main` ณ ตอนเริ่มงาน)
- ชื่อ commit: `refactor(search): isolate public API plugin and shared runtime`

## เป้าหมาย

ทำเฉพาะ Commit 30 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) โดยต่อจาก Commit 29 (`e84ce25`) ผลเทียบก่อนแก้พบว่า `a1763ed` เป็นการรวมโครง repository และไฟล์ที่ Git ติดตามใน `Search-System/` ไม่เปลี่ยนจากฐาน รวมถึงคำสั่งใน `package.json`

แยก Public Search เป็น Fastify child plugin ภายใต้ `/api` และให้แอปเป็นเจ้าของวงจรชีวิตของ Search runtime ชุดเดียว เพื่อให้ Console ใช้บริการค้นหาเดิมในอนาคต โดยไม่รับ Bearer auth หรือ error handler ของ Public Search ไปด้วย

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `src/app.ts` | ประกอบ runtime ที่ root, ผูก startup/shutdown, ลงทะเบียน child plugin เมื่อเปิด API | `/health` ยังเปิดโดยไม่ใช้ token และทุก route ยังได้ request ID จากเซิร์ฟเวอร์ |
| `src/runtime/search-runtime.ts` | รวมการสร้าง pool, cache, engines, catalog และ Search service โดยไม่ผูกกับ Fastify; ปิด cache ก่อน pool และปิด pool แม้ cache cleanup ล้มเหลว | ยังใช้เส้นทางค้นหาเดิมและปิดทรัพยากรชุดเดียว |
| `src/http/tool-api.routes.ts`, `src/http/not-found.ts` | จำกัด Bearer auth และ error handling ไว้ที่ `/api`; ผูก 404 ที่ prefix เดียวกันและใช้รูปแบบ 404 v1 ร่วมกับ root | Unknown `/api` ยังตอบ `401` เมื่อไม่มี token และ `404` เมื่อ token ถูกต้อง; route นอก `/api` ไม่ถูกบังคับด้วย auth ของ Search |
| `src/services/tool-api.service.ts` | export type สำหรับฉีด service เข้า plugin โดยไม่เปลี่ยน logic | Contract และการประมวลผล Search เดิม |
| `tests/tool-api.test.ts` | ขยาย regression สำหรับ unknown paths, API ปิด, sibling plugin และ lifecycle | ยืนยัน response เดิมและขอบเขตของ auth/error ด้วย fixture |
| `docs/dev-console/commit-roadmap-th.md` | ระบุสถานะ Commit 30 และลิงก์รายงาน | ติดตามผลตรวจและขั้นถัดไปได้จากแผนหลัก |

ไม่เปลี่ยน JSON schema v1, search engine/repository, migration, dependencies หรือ Docker Compose

## ผลตรวจ

| คำสั่งหรือกรณีทดสอบ | ก่อนแก้ | หลังแก้ | สภาพแวดล้อม |
|---|---|---|---|
| `npm run typecheck` | ผ่าน | ผ่าน | เครื่องพัฒนา |
| `npm run build` | ไม่ได้รัน | ผ่าน | TypeScript build ในเครื่อง |
| `npm test` | ผ่าน 1,274/1,274 | ผ่าน 1,278/1,278 | Node test runner, fixtures, PGlite และบริการจำลอง |
| `npm run test:docker` | ผ่าน 11/11 | ผ่าน 11/11 | Docker tooling tests ในเครื่อง ไม่ได้รัน Docker stack |
| ชุด `tool-api`, `database`, `query-cache-integration` | รวมอยู่ในชุดเต็ม | ผ่าน 113/113 | Fastify inject, fixture, PGlite และ lifecycle doubles |

- ตรวจ JSON v1, request ID, parser errors และ `503` ที่ไม่เปิดเผยข้อความจากฐาน; `/api`, `/api/` และ unknown paths ยังคง `401`/`404` ตาม token และมี `Cache-Control: no-store`
- เมื่อปิด API เส้นทางค้นหา รายละเอียด และ unknown `/api` ตอบ `404` แบบ v1 โดยไม่มี Bearer challenge; sibling plugin จำลองไม่รับ auth หรือการแปลง error เป็น `503` ของ Search
- ทดสอบปิด cache และ pool อย่างละครั้งแม้เรียก `app.close()` ซ้ำพร้อมกัน ทั้งหลัง startup สำเร็จและเมื่อ DB check ล้มเหลว เพิ่มกรณี cache cleanup ล้มเหลวแล้ว pool ยังถูกปิด

## การสาธิตให้อาจารย์

จากราก repository:

```bash
cd Search-System
node --import tsx --test tests/tool-api.test.ts tests/database.test.ts tests/query-cache-integration.test.ts
```

ผลที่ตรวจจริง: 113 tests ผ่าน ให้ดูเคส `unknown API routes keep auth`, `Search auth and error handling stay in the public API plugin` และ `app owns pool/cache cleanup once` เพื่อแสดง `401` → `404` ตาม token, การแยกขอบเขตจาก sibling route และการปิดทรัพยากรโดยไม่ใช้ token หรือฐาน production

## งานค้างและชุดถัดไป

- ยังไม่ได้ตรวจบน PostgreSQL native, โมเดลจริง หรือเซิร์ฟเวอร์ และยังไม่ได้ deploy; ผลชุดนี้ไม่ยืนยัน production cutover
- รอ review ก่อนรวมเข้า `main` ดู hash ของชุดงานจาก `git log`
- ยังไม่เริ่ม Commit 31: deadline ตลอดคำขอ พร้อม cancellation และการคืน connection ที่ตรวจด้วย driver จริง ส่วน readiness อยู่ Commit 35
