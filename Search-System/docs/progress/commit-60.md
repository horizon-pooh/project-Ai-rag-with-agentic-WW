# Commit 60 — Compose สำหรับ Search Console ในเครื่อง

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: พร้อม review; ยังไม่ได้ build/run บน Docker Engine
- ประเภท: Backend / Deployment
- Parent Git hash: `2374ecacb10d05ffe1c4ef205a0d6f8bfb3bc1ab` (`feature/search-dev-console`)
- ชื่อ commit: `feat(deploy): add isolated local Console Compose stack`

## สิ่งที่เปลี่ยน

- เพิ่ม `compose.console.yaml` สำหรับ API และ worker บนเครื่องทดสอบ มี migration image และ one-off profile แยก ค่าเริ่มต้นของ migration เป็น `plan` การลง SQL ต้องสั่ง `up` เอง
- แยกไฟล์ JSON ของ API, worker และ migrator ไว้นอก repo ตรวจสิทธิ์ไฟล์และ allowlist ของแต่ละ role โดย root filesystem และ config mount เป็นแบบอ่านอย่างเดียว
- เพิ่มคู่มือเริ่มระบบ ตรวจคิวหลัง restart และย้อน application image ที่เข้ากับ schema เดิม ไม่มีการ deploy ขึ้น BPLUTONIX

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Compose CLI v2.40.3 `config` | ผ่าน ตรวจ service ปกติและ profile `tools`, mount แยก, และคำสั่งเริ่มต้นของ migrator |
| Backend tests / typecheck / build | ผ่าน 1,324 รายการ ข้าม 2 native opt-in ตามค่าเริ่มต้น; typecheck/build ผ่าน |
| `npm run test:docker` | ผ่าน 11/11 เป็นชุดทดสอบเครื่องมือ Docker เดิม |
| Native PostgreSQL + Node entrypoints | ผ่าน 17/17 ตรวจ `plan` ด้วย JSON, ปฏิเสธไฟล์ของ role อื่น, API/worker ใช้ไฟล์แยก และงาน `verification` ที่ค้างตอนหยุด worker ยังทำต่อได้หลัง restart |
| Docker image build + Compose up | ยังไม่ได้ทดสอบ เพราะเครื่องนี้ไม่มี Docker Engine |

ดูขั้นตอนใน [คู่มือ Compose ในเครื่อง](../console-compose-local.md) งานถัดไปคือ Commit 61: เสิร์ฟหน้า Console บน Fastify
