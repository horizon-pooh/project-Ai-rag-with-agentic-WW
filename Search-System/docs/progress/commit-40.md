# Commit 40 — เชื่อม System Logs และรายละเอียดเหตุการณ์

- วันที่อัปเดต: 9 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ Chromium — พร้อม review
- ประเภท: Frontend
- Parent Git hash: `526764155b87bbac1a904e9654fed846ae8ba5c7` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): connect system logs and event details`

## เป้าหมาย

ทำ Commit 40 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ใช้ session gate จาก Commit 36 และประวัติกับ SSE จาก Commit 38 ให้ผู้ดูแลเปิดเหตุการณ์เดียวกันจากหน้า Overview และตรวจข้อมูลตาม Request ID ได้

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `frontend/src/system-logs.tsx`, `frontend/src/log-inspector.tsx` | อ่านรายการจาก API, กรองและแบ่งหน้าแบบ cursor พร้อมรายละเอียดทั้งสี่ส่วน | เปิดเหตุการณ์เดิมหลัง reload ได้; แยกผลว่าง การอ่านล้มเหลว สรุปที่ปิดบัง และเหตุการณ์ที่หาไม่พบ |
| `frontend/src/console-logs-api.ts`, `frontend/src/console-monitoring-client.ts` | ตรวจสัญญา response, จับคู่ Request ID และเลือกเฉพาะฟิลด์ summary ที่กำหนด | ข้อมูลดิบและข้อความข้อผิดพลาดดิบไม่ปรากฏในรายละเอียด |
| `frontend/src/overview.tsx`, `frontend/src/console-monitoring-hooks.tsx`, `frontend/src/overview-monitoring.ts` | เพิ่มลิงก์ไปเหตุการณ์ล่าสุดและใช้การอ่าน snapshot/SSE ร่วมกัน | Overview เปิดรายละเอียดตาม ID เดิมได้; หน้าล่าสุดพักและกลับมาอัปเดตสดได้ |
| `frontend/src/app.tsx`, `frontend/src/i18n.ts`, `frontend/src/styles.css` | เชื่อมหน้าจริงกับ route ภายใต้ session gate และเพิ่มข้อความสองภาษา | ใช้ได้จากเมนูเดิมและหน้าจอแคบ |

## ผลตรวจ

| คำสั่งหรือกรณีทดสอบ | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| Frontend `npm run typecheck`, `npm run build`, `npm test` | ผ่าน 15/15 tests | Node 24, Vite |
| Backend `npm test` | ผ่าน 1,304; ข้าม 2 ชุด native opt-in | Node fixtures, HTTP บน loopback และ PGlite |
| Chromium: Overview → System Logs → รายละเอียด | Request ID ตรงกัน; กรองแล้วเหลือ 1 รายการ; Incoming และ Response แสดง summary และ Related อธิบายว่าไม่มีเหตุการณ์ย่อย | Backend จริงบน loopback, mock catalog, PostgreSQL ชั่วคราว |
| Chromium: แบ่งหน้า อายุข้อมูล และ live updates | หน้าเก่าอ่านจาก cursor; เลื่อนเวลา fixture ให้พ้น 24 ชม. แล้วรายละเอียดแจ้งว่าอาจหมด retention; เหตุการณ์ใหม่ไม่แสดงตอนพักและกลับมาเมื่อ Resume | สภาพแวดล้อมทดสอบเดียวกัน |
| Chromium: จอ 390 px | เปิด deep link ของเหตุการณ์ได้โดยไม่ล้นแนวนอน | Chromium |

## การสาธิตให้อาจารย์

เริ่มที่ Overview บน [ระบบทดสอบ local](../../frontend/README.md#system-logs) ที่มีคำขอ Search บันทึกอยู่ เลือก **เปิดเหตุการณ์** แล้วชี้ว่า Request ID ตรงกับ URL และรายการใน System Logs ทดลองกรองด้วย ID เดิม เปิด Incoming Payload และ Response & Error เพื่อดูว่ามีเฉพาะสรุป แล้วทดลองพักและเปิด live updates ต่อ

## งานค้างและชุดถัดไป

- ประวัติชุดนี้มีหนึ่งเหตุการณ์สิ้นสุดต่อคำขอ ไม่มี trace ย่อยหรือสถานะ `truncated` แยก และ API `404` แยกไม่ได้ว่าพ้น retention หรือไม่เคยบันทึก
- Commit 41 เพิ่ม backend สำหรับ JSON Playground โดยใช้ Search execution เดิม
