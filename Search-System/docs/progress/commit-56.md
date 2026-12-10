# Commit 56 — Configuration API สำหรับฉบับร่างและเวอร์ชัน

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL ชั่วคราว — พร้อม review
- ประเภท: Backend
- Parent Git hash: `894b5beacd4db55cb6a74db04b0e53019823bfdf` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): add configuration drafts and version history`

## สิ่งที่เปลี่ยน

- เพิ่ม Configuration API ให้ดูค่าที่โปรเซสใช้พร้อมสถานะ credential ที่ปิดบัง เปิดฉบับร่าง ดู diff ตรวจค่า และเรียกดูเวอร์ชันย้อนหลัง
- แก้ได้สามค่า: ขนาด pool แค็ตตาล็อก, TTL และจำนวนรายการของ query cache โดยใช้ช่วงเดียวกับตัวอ่านค่าของระบบ ส่วนข้อมูล Search/โมเดล นโยบาย worker และประวัติแสดงแบบอ่านอย่างเดียว
- เพิ่ม Console migration `0008_configuration_drafts` เก็บ baseline, ฉบับร่างร่วมหนึ่งรายการ และเวอร์ชันที่ตรวจผ่านพร้อม Request ID คำขอที่ใช้ revision เก่าจะได้ `409`; แก้ฉบับร่างแล้วต้องตรวจใหม่
- Restore คัดลอกค่ากลับเป็นฉบับร่างใหม่ การตรวจผ่านหรือ restore ไม่เปลี่ยนค่าที่ Search ใช้

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Backend `npm run typecheck` และ `npm run build` | ผ่าน |
| Backend `npm test` | ผ่าน 1,315 รายการ ข้าม 2 native opt-in ตามค่าเริ่มต้น |
| Native PostgreSQL `CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts` | ผ่าน 15/15 รวมการลง migration, session/Origin/CSRF, การปิดบัง credential, ตรวจช่วงและ effective drift, ปฏิเสธ revision เก่า, ประวัติแก้ย้อนหลังไม่ได้ และ restore เป็นฉบับร่าง |

## การสาธิต

ใช้ [คู่มือ Configuration API](../console-configuration.md) กับฐาน Console ทดสอบ: เปิดฉบับร่าง เปลี่ยน TTL ตรวจ diff และ validate จากนั้น discard แล้ว restore เวอร์ชันเดิม สังเกตว่า `draft` เปลี่ยน ส่วน `active` และ `effective` ยังเป็นค่าเดิม งานถัดไปคือ Commit 57: นำเวอร์ชันไปใช้กับ API และ worker
