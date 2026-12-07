# Commit 33 — ระบบล็อกอินและ session สำหรับ Dev Console

- วันที่อัปเดต: 8 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL แยก — พร้อม review
- ประเภท: Backend
- Parent Git hash: `8a84876b82789a153362797db8fb8681c6b1cc1f` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): add admin authentication and sessions`

## เป้าหมาย

ทำเฉพาะ Commit 33 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ต่อยอดฐานแยกจาก Commit 32 ให้ Console มีบัญชีแรก, login/session/logout, CSRF, throttling และ audit โดยไม่ใช้หรือเปลี่ยน Bearer token ของ Public Search

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `src/app.ts`, `src/config/console-auth.config.ts`, `.env.console.example` | เปิด child plugin และ pool Console เฉพาะเมื่อเปิดใช้ ตรวจ origin/HTTPS และฐานก่อนรับงาน | Public Search รันได้ตามเดิมโดยไม่ต้องเปิด Console |
| `src/http/console-auth.routes.ts` | เพิ่ม `/admin/api/v1/login`, `/session`, `/logout` ใต้ prefix เดียวกัน ใช้ cookie, ตรวจ Origin/CSRF และจำกัดความถี่ login | Console ใช้ session ของตัวเอง; ข้าม origin หรือขาด CSRF แล้ว logout ไม่ได้ |
| `migrations-console/0002_admin_auth.sql`, `src/repositories/console-auth.repository.ts` | เพิ่มตารางบัญชี, session และ audit; จำกัด grants; บันทึก login/logout ใน transaction | session หมดอายุหลัง 8 ชั่วโมง, หมุน token เมื่อ login ใหม่ และ revoke เมื่อ logout |
| `src/services/console-credentials.ts`, `src/scripts/bootstrap-console-admin.ts`, `package.json` | hash รหัสด้วย salted scrypt, เก็บ hash ของ session token; CLI สร้างบัญชีแรกผ่าน stdin โดยไม่ให้ runtime สร้างบัญชี | ไม่มี route สมัครแอดมิน และ bootstrap ซ้ำไม่เปลี่ยนบัญชีเดิม |
| `tests/console-auth.test.ts`, `tests/console-database-native.test.ts`, `tests/console-database.test.ts` | ทดสอบ auth, CSRF, limiter, แยก credentials และรอบชีวิต session บน PostgreSQL | มีหลักฐานสาธิตโดยไม่ต้องเปิดเซิร์ฟเวอร์จริง |
| `docs/console-auth.md`, `docs/console-database.md` | เพิ่มสัญญา API และวิธีตั้งค่า/สาธิต | ใช้เป็นคู่มือเชื่อมหน้าล็อกอินรอบถัดไป |

## ผลตรวจ

| คำสั่งหรือกรณี | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| `npm run typecheck` | ผ่านก่อนและหลังแก้ | เครื่องพัฒนา |
| `npm test` ก่อนแก้ | ผ่าน 1,284; ข้าม 2 | Node 24, PGlite และ fixtures |
| `npm test` หลังแก้ | ผ่าน 1,290; ข้าม 2 (native แบบ opt-in) | Node 24, PGlite และ fixtures |
| `CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts` | ผ่าน 8/8 รวมกลุ่มทดสอบ | PostgreSQL 18.7, cluster ชั่วคราว และ Fastify inject |
| `npm run build`, `npm run test:docker` | build ผ่าน; tooling 11/11 | ไม่ได้เปิด Docker stack |

Native test ยืนยันว่า bootstrap ครั้งที่สองไม่สำเร็จ, เก็บเฉพาะ hash, session ที่หมดอายุหรือถูก revoke กลับมาใช้ไม่ได้ และ audit เก็บ request ID ตรงคำขอ ชุด fixture ยืนยัน cookie/Bearer ใช้ข้ามระบบไม่ได้ และ login เกินโควตาไม่เริ่ม query เพิ่ม ไม่มีการรันกับฐานหรือ credentials จริง

## การสาธิตให้อาจารย์

จาก `Search-System/` รันสองคำสั่งทดสอบตาม [คู่มือ Console Auth](../console-auth.md#ทดสอบ) แสดงเคส bootstrap ครั้งเดียว, login → session → logout, ผล `403` เมื่อ CSRF ไม่ผ่าน และผล `429` เมื่อเกินโควตา ผล native ที่ตรวจจริงผ่าน 8/8

## งานค้างและชุดถัดไป

- ยังไม่มี frontend, ยังไม่ deploy และยังไม่ได้ตรวจ browser/reverse proxy ของจริง
- Throttling เป็นแบบต่อโปรเซส; retention สำหรับ session/audit และ readiness แยกยังไม่ได้เปิดใช้งาน
- งานถัดไปคือ Commit 34 (frontend shell, navigation และภาษาไทย/อังกฤษ)
