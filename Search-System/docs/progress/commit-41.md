# Commit 41 — Backend สำหรับ JSON Playground

- วันที่อัปเดต: 9 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL แยก — พร้อม review
- ประเภท: Backend
- Parent Git hash: `efa1b1148b698cc335077da3f6b0070aefa1bb89` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): add session-authenticated search playground`

## เป้าหมาย

ทำ Commit 41 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ใช้ Search runtime จาก Commit 30–31, Console session จาก Commit 33 และประวัติจาก Commit 37–38 ให้ browser ส่ง Search v1 JSON ผ่าน Console และตามผลด้วย Request ID เดิมได้

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `src/http/search-post.ts`, `src/http/tool-api.routes.ts` | ใช้ Search handler, validation และ deadline ร่วมกัน | JSON เดียวกันให้ผลและสถานะเดียวกันบน runtime และ catalog เดียวกัน |
| `src/http/console-auth.routes.ts`, `src/app.ts`, `src/deployment/playground-openapi.ts` | เพิ่ม POST สำหรับรัน JSON และ GET สำหรับ OpenAPI พร้อม examples; POST ตรวจ Console session, Origin และ CSRF | browser ใช้ session เดิมและอ่าน reference ได้โดยไม่ใช้ Bearer token |
| `migrations-console/0004_playground_history_source.sql`, telemetry writer/reader/hooks | แยก `source` ในประวัติและ SSE; aggregate ยังนับเฉพาะ Public Search | เปิดประวัติ Playground ด้วย Request ID โดยยอด Public Search ไม่เพิ่ม |
| `tests/console-playground.test.ts`, `tests/tool-api.test.ts`, `tests/console-database-native.test.ts`, `docs/console-playground.md` | เพิ่ม regression และคู่มือสัญญา API | ตรวจผลเทียบ Public Search, error paths และประวัติบนฐานชั่วคราวได้ |

## ผลตรวจ

| คำสั่งหรือกรณีทดสอบ | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| Backend `npm run typecheck`, `npm run build`, `npm test` | ผ่าน 1,309; ข้าม 2 ชุด native opt-in | Node 24, fixtures และ PGlite |
| Playground fixture | ผ่าน 4/4; ตรวจ session/CSRF, JSON-only, deadline, capture และ reference | Fastify inject |
| Public/Playground parity | ผลจัดอันดับ, clarification และ conflict ตรงกัน; Request ID ต่างกันและตรงกับ header ของแต่ละคำขอ | repository จริงกับ SQL fixture ใน PGlite |
| Native Console + Deadline | ผ่าน 16/16; อ่านประวัติ Playground ได้ และยอด Public Search คงเดิม | PostgreSQL 18.7 ชั่วคราว |
| Frontend `npm test`; Backend `npm run test:docker` | ผ่าน 15/15 และ 11/11 | Node fixtures และ Docker tooling |

## การสาธิตให้อาจารย์

รันชุดทดสอบใน [คู่มือ Playground](../console-playground.md#สาธิตจาก-fixture) เปรียบเทียบผลจาก JSON เดียวกันในสองเส้นทาง เปิด reference เพื่อชี้ schema/examples แล้วดู native case ที่ตาม Request ID ในประวัติได้โดยไม่เพิ่มยอด Public Search

## งานค้างและชุดถัดไป

- ก่อนใช้บนระบบจริงต้อง apply migration `0004_playground_history_source` ในฐาน Console; ยังไม่ได้ apply บนระบบจริง
- Commit 42 เชื่อม editor, Send, examples และ response viewer กับ API นี้
