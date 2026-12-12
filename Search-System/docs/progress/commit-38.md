# Commit 38 — API สถานะ ตัวชี้วัด ประวัติ และ SSE

- วันที่อัปเดต: 9 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL แยก — พร้อม review
- ประเภท: Backend
- Parent Git hash: `ba07e47b7a96f6644aa2c6d9cd8f4410a634eccb` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): expose monitoring APIs and live telemetry`

## เป้าหมาย

ทำเฉพาะ Commit 38 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ใช้ readiness ของ Commit 35 และ telemetry ของ Commit 37 ให้ Overview และ System Logs มีสัญญา API สำหรับใช้งานจริงในชุดถัดไป

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `src/http/console-auth.routes.ts`, `src/schemas/console-telemetry.schema.ts` | เพิ่ม `/status`, `/metrics`, `/logs`, `/logs/:request_id` และ `/events` ภายใต้ Console session พร้อม schema และสถานะ error | แยก readiness, สถานะ stream, ผลว่าง และกรณีอ่านไม่ได้ |
| `src/repositories/console-telemetry.repository.ts` | อ่านฐาน Console เดิม แบ่งหน้าแบบ cursor กรองตาม Request ID, route, outcome, status และเวลา; รวมจำนวนคำขอ, 5xx และช่วง p95 | เปิด log ต้นทางและอ่าน metrics ตามหน้าต่างเวลาที่ระบุได้ |
| `src/runtime/telemetry-stream.ts`, `src/http/console-telemetry-stream.ts`, `src/repositories/search-telemetry.repository.ts`, `src/app.ts` | ส่งเฉพาะรายการที่ commit สำเร็จ บัฟเฟอร์ 200 รายการต่อโปรเซส ตรวจ session ซ้ำ จำกัด 16 streams และตัด socket ที่ค้าง | Reconnect แล้วเล่นซ้ำได้ในขอบเขตบัฟเฟอร์ หาก cursor ใช้ไม่ได้ รับ `gap` เพื่ออ่านประวัติใหม่ |
| `tests/console-telemetry.test.ts`, `tests/console-database-native.test.ts`, `docs/console-monitoring.md` | เพิ่ม regression ของ API/stream และสัญญาสำหรับ frontend | สาธิตได้บน loopback และฐาน PostgreSQL ชั่วคราว |

## ผลตรวจ

| คำสั่งหรือกรณีทดสอบ | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| `npm run typecheck`, `npm run build` | ผ่าน | Node 24 |
| `npm test` | ผ่าน 1,304; ข้าม 2 ชุด native opt-in | Node fixtures, HTTP บน loopback และ PGlite |
| ชุด `console-telemetry.test.ts` | ผ่าน 6/6 ในชุดหลัก | auth, validation, replay/gap/reconnect, session expiry/revocation, capacity, backpressure และ cleanup |
| ชุด native Console + Deadline | ผ่าน 16/16 (Console 11, Deadline 5) | PostgreSQL 18.7 cluster ชั่วคราว |
| `npm run test:docker` | ผ่าน 11/11 | Docker tooling |

Native test ยืนยันว่าตัวชี้วัดนับ 221 คำขอแม้ history เก็บ 200 รายการ, cursor ไม่ข้ามรายการที่เวลาต่างกันหนึ่งไมโครวินาที, API คืน `503` เมื่ออ่านตารางไม่ได้ และ Console ยังคงแยกจากฐานสินค้า

## การสาธิตให้อาจารย์

ใช้คำสั่งใน [คู่มือ Console Monitoring](../console-monitoring.md#สาธิตด้วย-fixture) จาก `Search-System/` แสดง stream ที่ไม่ส่งรายการก่อน commit → รับรายการด้วย Request ID เดียวกับ Public API → reconnect เพื่อ replay → ส่ง cursor ที่มาจากคนละโปรเซสเพื่อเห็น `gap` จากนั้นแสดง metrics และประวัติที่อ่านจากฐานชั่วคราว

## งานค้างและชุดถัดไป

- SSE replay มีขอบเขตต่อโปรเซส; เมื่อ restart หรือสลับ instance ให้ frontend โหลด `/logs` ใหม่ ส่วนพฤติกรรมผ่าน production proxy จะตรวจในช่วง deploy
- Commit 39 เชื่อม Overview & System Health กับ API นี้; Commit 40 เชื่อม System Logs
