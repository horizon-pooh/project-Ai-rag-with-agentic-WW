# Commit 36 — เชื่อม Login และ session gate ของ Dev Console

- วันที่อัปเดต: 8 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ Chrome — พร้อม review
- ประเภท: Frontend
- Parent Git hash: `bb9fceccdb97ff613c47d5debfe8fec231b6ea82` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): connect frontend authentication and session gate`

## เป้าหมาย

ทำเฉพาะ Commit 36 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) โดยเชื่อม Console shell จาก Commit 34 เข้ากับ auth API จาก Commit 33 และรองรับกรณี dependency ไม่พร้อมตาม Commit 35 เมื่อ session หมดอายุให้ล็อกอินใหม่แล้วกลับหน้าเดิม ไม่ส่ง mutation ที่ค้างซ้ำอัตโนมัติ

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `frontend/src/console-auth-api.ts`, `frontend/src/use-console-session.ts` | Typed client สำหรับ login/session/logout, ตรวจ envelope, แยก error, timeout และยกเลิกการตรวจเก่า; ส่ง CSRF ตอน logout | ใช้ HTTP-only cookie ผ่าน same-origin; API ไม่พร้อมแสดง retry โดยไม่เปิดหน้าที่ต้องล็อกอิน |
| `frontend/src/app.tsx`, `frontend/src/return-path.ts` | ปิด route ทั้งหมดจน session ผ่าน; เก็บเส้นทางกลับเฉพาะหน้า Console ที่อนุญาต; เก็บ draft/filter ในหน่วยความจำสำหรับบัญชีเดิม | ล็อกอินแล้วกลับหน้าเดิมพร้อม query/hash; ไม่เอา draft ของบัญชีเดิมไปแสดงกับบัญชีอื่น |
| `frontend/src/login.tsx`, `frontend/src/console-shell.tsx`, `frontend/src/i18n.ts`, `frontend/src/styles.css` | เพิ่มฟอร์มล็อกอิน, ข้อความสถานะไทย/อังกฤษ และปุ่ม logout บนเดสก์ท็อปหรือ drawer | อ่านเหตุผลเมื่อรหัสไม่ถูก, session หมดอายุ หรือ auth ล่ม; logout สำเร็จแล้วล้าง draft/filter |
| `frontend/vite.config.ts`, `frontend/README.md`, `docs/console-auth.md` | เพิ่ม proxy แบบ loopback เฉพาะ Admin API และคู่มือรัน local | ทดลอง browser → Vite → Fastify ได้โดยไม่ต้องเปิดเซิร์ฟเวอร์จริง |
| `frontend/tests/console-auth.test.ts` | เพิ่มเทสต์ DTO/error, CSRF, ไม่ retry mutation และ return path | ไม่แสดง error ดิบและไม่ redirect ไปปลายทางนอก Console |

## ผลตรวจ

| คำสั่งหรือกรณี | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| Frontend `npm run typecheck`, `npm test` ก่อนแก้ | ผ่าน; tests 4/4 | Node 24 |
| Frontend `npm run typecheck`, `npm run build`, `npm test` หลังแก้ | ผ่าน; tests 7/7 | Node 24 + Vite |
| Backend `npm run typecheck`, `npm test` | ผ่าน; 1,293 ข้าม 2 (native opt-in) | Node 24, PGlite และ fixtures |
| `CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts` | ผ่าน 10/10 | PostgreSQL แยกในเครื่อง |
| Chrome smoke | ผ่าน | Chrome/Playwright, Vite proxy → Fastify auth plugin จริง, auth store จำลอง |

Chrome ยืนยัน deep link → login → หน้าเดิม, รหัสผิด, cookie `HttpOnly`, หมดอายุตามเวลาแล้วกลับไปหน้าเดิมพร้อม draft โดยไม่ replay, logout บนมือถือ, และการกด **Check again** หลัง API ตอบ `503` แก้ regression ที่ logout ด้วยตัวเองยังจำหน้าเดิมไปใช้ตอน login ครั้งถัดไปแล้ว เทสต์ PostgreSQL ตรวจอีกชั้นว่า session และการ revoke ทำงานกับฐานจริงในเครื่อง การทดสอบ browser และ PostgreSQL เป็นคนละชุด

## การสาธิตให้อาจารย์

เปิดฐานทดสอบและรันตาม [คู่มือ frontend](../../frontend/README.md) จากนั้นเปิด `/console/playground?example=tv#request-draft` ก่อนล็อกอิน หลังล็อกอินจะกลับมาที่ URL เดิม ทดสอบสลับภาษาและใช้เมนูมือถือออกจากระบบ หากต้องการสาธิตหมดอายุโดยไม่รอ 8 ชั่วโมง ให้ลด `expires_at` ของ session **ในฐานทดสอบเท่านั้น** แล้วสลับออกและกลับมาที่หน้าต่างเพื่อกระตุ้นการตรวจ session จากนั้นล็อกอินอีกครั้งและดูว่า draft ที่ยังไม่ส่งยังอยู่

## งานค้างและชุดถัดไป

- ยังไม่ได้เชื่อม feature API เช่น Playground หรือ Overview จึงยังไม่มี mutation ของฟีเจอร์ให้กดยืนยัน และยังไม่ได้เสิร์ฟ frontend ผ่าน production Fastify
- เซิร์ฟเวอร์จริงยังปิดไว้ได้ งานถัดไปคือ Commit 37 (telemetry และ request history)
