# Commit 42 — หน้า JSON Playground เชื่อม Search API

- วันที่อัปเดต: 9 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ Chromium — พร้อม review
- ประเภท: Frontend
- Parent Git hash: `3e799e87becab94c9654db6488e4482e3923db16` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): connect JSON playground to search API`

## เป้าหมาย

ทำ Commit 42 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ให้ผู้ดูแลแก้และส่ง Search v1 JSON ผ่าน Console session ตาม API จาก Commit 41 พร้อมอ้างผลกับ JSON ที่ส่งจริงและ Request ID เดิม

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `frontend/src/playground.tsx`, `frontend/src/app.tsx` | เชื่อม editor กับตัวอย่างจาก OpenAPI และปุ่มส่ง เก็บ snapshot ของข้อความที่ส่งแยกจาก draft | แก้ draft ระหว่างรอผลได้ โดย response และ Request ID ยังอ้างคำขอเดิม |
| `frontend/src/console-playground-api.ts` | ตรวจ JSON object/ขนาด UTF-8, ส่งข้อความเดิมด้วย session cookie และ CSRF, ตรวจ `X-Request-ID` ตรงกับ response | JSON ผิดยังอยู่ใน editor และไม่ถูกส่ง; API error ที่ยืนยันได้ยังเปิดดู JSON ได้ |
| `frontend/src/i18n.ts`, `frontend/src/styles.css`, `frontend/README.md` | เพิ่มหัวข้อ schema, ป้าย snapshot และข้อความไทย/อังกฤษ | เปิดเอกสารอ้างอิงจากหน้าเดียวและใช้งานได้บนจอแคบ |
| `frontend/tests/console-playground.test.ts` | เพิ่ม regression ของ reference, invalid draft, exact body, session expiry และ ID ไม่ตรงกัน | ทดสอบสัญญาการส่งโดยไม่เปิดระบบจริง |

## ผลตรวจ

| คำสั่งหรือกรณีทดสอบ | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| Frontend `npm test`, `npm run typecheck`, `npm run build` | ผ่าน 19/19 และ build ผ่าน | Node 24, Vite |
| Backend `npm test` | ผ่าน 1,309; ข้าม 2 ชุด native opt-in | Node fixtures, HTTP loopback และ PGlite |
| Chromium: reference, invalid JSON, ส่งและแก้ draft | โหลดตัวอย่างและสคีมาได้; JSON ผิดไม่เกิด POST; API ตอบ `200 no_matches` และ ID ในลิงก์ Logs ตรงกับ response ขณะที่ draft ถูกแก้ต่อ | Vite, Fastify Backend บน loopback, catalog/session fixtures |
| Chromium: session และหน้าจอแคบ | POST หลัง revoke ได้ `401`; ล็อกอินบัญชีเดิมแล้วได้ draft กลับมาโดยไม่มี POST เพิ่ม; กรอบ 390 px ไม่ล้นแนวนอน | Chromium บน fixture เดียวกัน |

## การสาธิตให้อาจารย์

เปิด `/console/playground` ตาม [คู่มือ frontend](../../frontend/README.md#playground) ที่เปิด Search runtime บนระบบทดสอบ โหลดตัวอย่างแล้วทำ JSON ให้ผิดเพื่อดูว่าระบบรักษา draft ไว้ จากนั้นแก้และกดส่ง เปิด **JSON ที่ส่ง** คู่กับผลลัพธ์และ Request ID แล้วแก้ draft เพื่อดูว่าผลยังอ้างฉบับเดิม

## งานค้างและชุดถัดไป

- Browser smoke ใช้ catalog/session fixtures บนเครื่อง งานนี้ยังไม่ได้ deploy หรือเปิดเซิร์ฟเวอร์จริง
- Commit 43 เพิ่ม Pipeline/Ranking trace ใน Backend
