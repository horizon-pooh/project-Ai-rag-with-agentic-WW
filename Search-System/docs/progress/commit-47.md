# Commit 47 — คิวงานและ worker แบบทนต่อการหยุดทำงาน

- วันที่อัปเดต: 9 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL แยก — พร้อม review
- ประเภท: Backend
- Parent Git hash: `623499b525eca2501e1691ed2b0b7113925f39fe` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): add durable jobs and worker recovery`

## เป้าหมาย

ทำ Commit 47 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ให้คิวและประวัติงานอยู่ในฐาน Console, ป้องกัน submit ซ้ำ, ควบคุมการทำงานพร้อมกัน และมี checkpoint/attempts/events สำหรับกู้คืน

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `migrations-console/0006_durable_jobs.sql`, `src/repositories/console-jobs.repository.ts` | เพิ่ม jobs, attempts และ events, idempotency ต่อบัญชี, lease และ scope lock ระดับ entity | ส่งซ้ำคืน Job ID เดิม; worker เก่าบันทึกหรือปิดงานไม่ได้หลังเสีย lease |
| `src/http/console-jobs.routes.ts`, `src/http/console-auth.routes.ts`, `src/app.ts` | เพิ่ม API submit/list/detail และ Cancel/Resume/Retry ภายใต้ session/Origin/CSRF | แยกการขอยกเลิกกับการยืนยัน; คำสั่งควบคุมอ้าง attempt ปัจจุบัน |
| `src/runtime/console-job-worker.ts`, `src/scripts/run-console-worker.ts`, config/identity | เพิ่ม worker process, heartbeat, recovery และ role แยก; มี verification handler | กู้ checkpoint หลัง lease หมดอายุและทำต่อด้วย attempt ใหม่ได้ |
| `tests/console-database-native.test.ts`, `docs/console-jobs.md` | ตรวจการส่งซ้ำพร้อมกัน สอง worker, recovery, cancellation และสิทธิ์ role | สาธิตด้วยฐาน PostgreSQL ชั่วคราว ไม่ต้องเข้าฐานจริง |

## ผลตรวจ

| คำสั่งหรือกรณีทดสอบ | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| Backend `npm run typecheck`, `npm run build`, `npm test` | ผ่าน 1,310; ข้าม 2 ชุด native opt-in | Node 24, HTTP fixtures และ PGlite |
| Native Console + Deadline | ผ่าน 17/17 | PostgreSQL 18.7 ชั่วคราว |
| กรณี jobs | ยืนยัน concurrent submit dedup, scope fence, จำลอง worker หยุดด้วย lease หมดอายุ, resume จาก checkpoint, retry ตามสถานะ, cancel หลัง worker ack และแยกสิทธิ์ | Fastify และ PostgreSQL ชั่วคราว |
| Frontend `npm test`; Backend `npm run test:docker` | ผ่าน 25/25 และ 11/11 | Node fixtures และ Docker tooling |

## การสาธิตให้อาจารย์

รัน native suite ตาม [คู่มือ Console Jobs](../console-jobs.md) แล้วชี้ว่า submit ซ้ำได้ Job ID เดิม, scope เดียวกันทำพร้อมกันไม่ได้, และเมื่อ lease หมดอายุสามารถ Resume โดยคง checkpoint กับ attempts ก่อนหน้า จากนั้นดู `cancel_requested` ก่อนที่ worker จะยืนยันเป็น `cancelled`

## งานค้างและชุดถัดไป

- ก่อน apply `0006` ต้อง provision role `search_console_worker` แยกบนฐาน Console ยังไม่ได้ apply หรือ deploy บนระบบจริง
- Commit 48 เพิ่ม Embedding adapter และการป้องกัน side effect ซ้ำในฐานสินค้า; ชุดนี้มีเฉพาะ verification handler
