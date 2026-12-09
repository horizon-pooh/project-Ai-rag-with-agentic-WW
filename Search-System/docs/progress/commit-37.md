# Commit 37 — เก็บประวัติและตัวชี้วัดคำขอ Search

- วันที่อัปเดต: 8 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL แยก — พร้อม review
- ประเภท: Backend
- Parent Git hash: `ce8834598931839a03df3e1fb145995dec72121e` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): capture bounded search telemetry`

## เป้าหมาย

ทำเฉพาะ Commit 37 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ต่อยอด deadline, ฐาน Console แยก และ auth จาก Commit 31–33 ให้ Public Search มี telemetry ที่ตามด้วย Request ID ได้ พร้อม history เริ่มต้น 200 รายการและ metrics รวม โดยไม่ให้การเขียน Console เปลี่ยนการตอบ Search

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `src/http/search-telemetry.hooks.ts`, `src/http/tool-api.routes.ts` | เก็บเฉพาะ metadata และสรุปแบบ allowlist หลัง auth พร้อม Request ID เดิมและ event เมื่อ client disconnect | คำค้น, credentials และข้อมูลสินค้าไม่ลง history; JSON v1 เดิมไม่เปลี่ยน |
| `src/runtime/search-telemetry.ts`, `src/app.ts` | เขียนนอกเส้นทางตอบ Search; จำกัดคิว, batch และ cooldown; เปิดเมื่อใช้ฐาน Console | Search ตอบได้แม้ writer ติดหรือล้มเหลว |
| `migrations-console/0003_search_telemetry.sql`, `src/repositories/search-telemetry.repository.ts` | เพิ่ม history 200 รายการและ metrics ราย minute/route/status/latency bucket ในฐาน Console เขียนพร้อมกันใน transaction; มี retention ตามเวลา | Metrics ไม่ลดลงเมื่อ history ถูกตัดตามเพดานจำนวน |
| `tests/search-telemetry.test.ts`, `tests/console-database-native.test.ts`, `docs/search-telemetry.md` | เพิ่ม regression และทดสอบการเขียน/เก็บกวาดกับฐานแยก | มีหลักฐานสาธิตโดยไม่ต้องเปิดฐานจริง |

## ผลตรวจ

| คำสั่งหรือกรณี | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| `npm run typecheck`, `npm test` ก่อนแก้ | ผ่าน; tests 1,293 ข้าม 2 | Node 24, fixtures/PGlite |
| `npm run typecheck`, `npm run build`, `npm test` หลังแก้ | ผ่าน; tests 1,298 ข้าม 2 (native opt-in) | เครื่องพัฒนา |
| ชุด telemetry | ผ่าน 5/5 | Fastify inject, HTTP จริงบน loopback และ writer จำลอง |
| ชุด native Console + Deadline | ผ่าน 16/16 (Console 11, Deadline 5) | PostgreSQL 18.7 แยกในเครื่อง |
| `npm run test:docker` | ผ่าน 11/11 | Docker tooling ไม่เปิด stack |

Native test ตรวจว่าแอปเขียนลง Console pool จริง, metrics นับ 220 ขณะที่ history เหลือ 200, event ID ซ้ำที่ยังอยู่ในประวัติไม่นับเพิ่ม และ maintenance ล้างข้อมูลเก่า ชุด HTTP ตรวจว่า writer ติดหรือล้มเหลวแล้ว Search ยังตอบได้ การตัดการเชื่อมต่อมี event เดียว และไม่พบข้อความดิบใน capture

## การสาธิตให้อาจารย์

เปิด [คู่มือ telemetry](../search-telemetry.md#สาธิตบนฐานชั่วคราว) แล้วรันทั้งสองชุดจาก `Search-System/` ชี้ผลของ request ID, capture ที่เหลือแค่ flag/จำนวน และ native case ที่ metrics นับครบแม้ history มีเพดาน 200

## งานค้างและชุดถัดไป

- ยังไม่ได้ apply migration บนเซิร์ฟเวอร์จริง หรือวัด throughput/พฤติกรรม retention บน production
- Metrics นับเฉพาะงานที่บันทึกสำเร็จและไม่มีช่องอ่านผ่าน HTTP ในรอบนี้
- งานถัดไปคือ Commit 38 (metrics/log API และ SSE)
