# Commit 48 — Embedding jobs, dry-run และงบข้าม attempts

- วันที่อัปเดต: 9 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ PostgreSQL แยก — พร้อม review
- ประเภท: Backend
- Parent Git hash: `fe49b7df4ec074a0de14ef56be999ac7eba3ac47` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): run embedding backfills as durable jobs`

## สิ่งที่เปลี่ยน

- Jobs API รับงาน `embedding` แบบ `dry_run` และ `write` พร้อม model/profile และเพดานเอกสาร โทเคน และเวลา Migration `0007` เก็บ options ในฐาน Console; key เดิมคืนงานเดิมเฉพาะเมื่อ options ตรงกัน
- Worker ใช้ backfill runner เดิมและบัญชี `embedding_worker` แยกจากฐานคิว Dry-run ใช้ tokenizer สำหรับประมาณงานโดยไม่เรียกสร้างเวกเตอร์หรือเขียนตารางเวกเตอร์
- Worker เก็บงบและ cursor ใน checkpoint ก่อนเรียกสร้างเวกเตอร์ ถ้าเวกเตอร์ commit ก่อน checkpoint จะตรวจ source hash, template, profile และเวกเตอร์ที่บันทึกไว้โดยไม่เรียกโมเดลซ้ำ ถ้ายืนยันไม่ได้จะนับ `unconfirmed` และคงงบเดิมไว้เพื่อไม่ทำงานซ้ำโดยไม่ทราบผล

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Backend `npm run typecheck`, `npm run build`, `npm test` | ผ่าน 1,313; ข้าม 2 ชุด native opt-in |
| PostgreSQL native: Console + Deadline | 17/17; รวม migration, validation/idempotency และ worker claim |
| Backfill suite (รวมใน Backend) | 33/33; ทดสอบ dry-run, budget, hash/template guards และจำลอง checkpoint ล้มเหลวหลัง vector commit ด้วย PGlite/pgvector และ provider จำลอง |
| Frontend `npm test`, Backend `npm run test:docker` | 25/25 และ 11/11 |

## การสาธิต

รัน `node --import tsx --test tests/embedding-backfill.test.ts` จาก `Search-System/` ดูกรณี dry-run ที่ไม่มีเวกเตอร์ และกรณี checkpoint ล้มเหลวหลังสร้างเวกเตอร์แรก เมื่อ Resume จะนับเวกเตอร์เดิมและใช้โทเคนที่เหลือกับเอกสารถัดไป ดูตัวเลือก API และวิธีเปิด worker ใน [คู่มือ Console Jobs](../console-jobs.md)

## งานถัดไป

- ชุด 48 ทดสอบด้วย fixture ยังไม่ได้รันกับโมเดลหรือฐานสินค้าจริง
- Commit 49 เพิ่มหน้า Transformation แท็บ Jobs และ Embeddings
