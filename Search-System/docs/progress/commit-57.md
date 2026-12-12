# Commit 57 — เปิดใช้ Configuration และรอการยืนยันจาก API/worker

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL ชั่วคราว — พร้อม review
- ประเภท: Backend
- Parent Git hash: `42890d9c3ce89d4f0d933992af63935727ea7b18` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): activate validated configuration with runtime acknowledgements`

## สิ่งที่เปลี่ยน

- เพิ่ม `/activate` ให้ยืนยันเวอร์ชันของฉบับร่างและวิธีเปิดใช้ บันทึกคำขอใน Console migration `0009_configuration_activation` และเลื่อน `active` เมื่อ API กับ worker ยืนยันครบ
- เปลี่ยน TTL/จำนวนรายการของ cache โดยใช้ pool เดิม คำขอที่เริ่มแล้วใช้ runtime เดิมจนจบ หากเปลี่ยนขนาด pool โปรเซสเดิมรอให้เริ่ม API ใหม่
- Worker ยืนยันระหว่างงาน และเก็บ Configuration version ของแต่ละงานตั้งแต่เข้าคิว งานเดิมและการ retry ใช้ตัวเลือกเดิม

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Backend `npm run typecheck`, `npm run build`, `npm test` | ผ่าน; tests 1,316 รายการ ข้าม 2 native opt-in ตามค่าเริ่มต้น |
| Native PostgreSQL `CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts` | ผ่าน 16/16 ครอบคลุม candidate ไม่พร้อมแล้วกู้คืน, worker ยังทำงานเดิม, การตรึง version ของงาน, การรอ restart และการอ่านค่า active หลังเริ่ม API ใหม่ |
| Frontend regression | tests 38/38, typecheck และ build ผ่าน |

## การสาธิตและขอบเขต

ใน [คู่มือ Configuration API](../console-configuration.md) ลองเปลี่ยน TTL แล้วตรวจ `activation` จน API และ worker ยืนยันครบ จากนั้นลองเปลี่ยน pool เพื่อดูการรอ restart ใช้ API หนึ่งโปรเซสกับ worker หนึ่งโปรเซสต่อฐาน การทดสอบ restart สร้าง Fastify app ใหม่บนฐานชั่วคราวชุดเดิม ไม่มีการ deploy งานถัดไปคือ Commit 58: หน้า Configuration หกแท็บ
