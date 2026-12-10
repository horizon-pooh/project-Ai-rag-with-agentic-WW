# Commit 63 — คู่มือเดโม กู้คืน และรายงานส่งอาจารย์

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: อนุมัติให้ push
- ประเภท: เอกสารและส่งมอบ
- Parent Git hash: `1eca6981103a419cae6c4ee623328c53423baf68` (`feature/search-dev-console`)
- ชื่อ commit: `docs(console): deliver demo and recovery handoff`

## สิ่งที่ส่งมอบ

- [คู่มือเดโมและกู้คืนภาษาไทย](../dev-console/demo-and-recovery-th.md) ครอบคลุมการเปิด fixture, สคริปต์สาธิตจาก Search ถึง Configuration, การกู้คิว/เพิกถอน session และขั้นตอนสำรอง กู้คืน และย้อนรุ่น
- [รายงานส่งอาจารย์](../dev-console/instructor-report-th.md) สรุปผลที่พิสูจน์ได้พร้อม Git hash และเชื่อมตาราง 34 ข้อจาก Commit 62 แยกข้อจำกัดเรื่องข้อมูล โมเดล และการติดตั้งจริง

## ผลซ้อมกู้คืนและย้อนรุ่น

วันที่ 10 ธันวาคม 2569 ซ้อมบน PostgreSQL 18.7 ในเครื่อง ใช้ข้อมูลจาก E2E fixture และสร้าง cluster ปลายทางใหม่ที่มี `system_identifier` ต่างจากต้นทาง

| การตรวจ | ผลที่ได้ |
|---|---|
| Backup และ restore | `pg_dump --format=custom`, `pg_restore --list` และ `pg_restore --exit-on-error --single-transaction` ผ่านทั้ง `search_console` และ `supabase_db_product` สร้าง roles และเตรียม database ACL ก่อน restore |
| Schema และข้อมูล | Console migration plan ได้ `pending: []`; Console checksum ledger 9 รายการ, catalog ledger 12 รายการ; Article `100000` ราคา `20100.00`, ราคาอีกสองรายการคงเดิม |
| เปิดข้อมูลผ่าน API หลัง restore | ใช้ runtime roles จริงกับฐานที่กู้; login ใหม่ได้, Public Search ตอบ `200`, อ่าน alias เดิม, งาน `verification` ที่ `completed` และ draft ที่ผ่าน validation พร้อม version ID เดิมได้ |
| ย้อนรุ่นแอป | ตรวจว่า `5b3942e` ถึง `1eca698` ไม่มี migration เปลี่ยน แล้วสลับโหลด backend จาก Git revision `5b3942e` ด้วย dependencies ชุดเดียวกัน ทดสอบ Search และ Admin API ชุดเดิมผ่านบนฐานที่กู้ โดยไม่ย้อน SQL |

การซ้อมย้อนรุ่นใช้ Fastify inject กับ PostgreSQL จริง ครอบคลุม backend API ที่ระบุ ส่วน image/worker/browser ของรุ่นก่อนและการสลับปลายทางจริงยังไม่ได้ซ้อม การซ้อมกู้คืนยืนยันการอ่านงานเดิมที่เสร็จแล้ว; การเดินงานหลัง restart มีหลักฐานแยกใน Commit 62

## งานที่ยังต้องยืนยันก่อน cutover

ทดสอบ Docker Engine บนเครื่องเป้าหมาย, ประเมินโมเดลด้วยคำค้นและเฉลยจริงหากต้องการวัดคุณภาพ, และขออนุมัติก่อนสลับปลายทางจริง นี่คือชุดสุดท้ายของ roadmap ปัจจุบัน
