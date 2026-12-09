# Commit 51 — API Preview และยืนยัน Sync ราคา

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: ผ่านตรวจด้วย PostgreSQL ชั่วคราว — พร้อม review
- ประเภท: Backend
- Parent Git hash: `e7a95e2dfeec383ddd0356e7d27bb844df5c4479` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): preview and apply demo price changes`

## สิ่งที่เปลี่ยน

- เพิ่ม `POST /admin/api/v1/sync/prices/preview` สำหรับไฟล์สาธิต ตรวจรหัส หมวด สถานะสินค้า และแสดงราคาเดิม/ใหม่ด้วย decimal โดยไม่เขียนฐาน
- เพิ่ม `POST /admin/api/v1/sync/prices/apply` ซึ่งรับ Preview จาก session เดิม ตรวจว่าข้อมูลยังตรง แล้วอัปเดตเฉพาะราคาและบันทึกการยืนยันใน transaction เดียว ส่งคำขอยืนยันเดิมซ้ำได้โดยไม่อัปเดตซ้ำ
- บัญชี `search_price_sync` ใช้แค็ตตาล็อกเดียวกับ Search แต่เขียนได้เฉพาะราคาสินค้าจำลองที่เข้าเงื่อนไข การเปิดใช้และสคริปต์เตรียมสิทธิ์มีไว้สำหรับฐานทดสอบแยก ส่วน `search_api` อ่านอย่างเดียวตามเดิม

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Backend `npm run typecheck`, `npm run build`, `npm test` | ผ่าน 1,313; ข้าม 2 ชุด native opt-in |
| PostgreSQL native: Console + Deadline | ผ่าน 18/18 รวม Preview ไม่มีการเขียน, ตรวจสิทธิ์และ session, ยืนยันซ้ำพร้อมกัน, ราคาเปลี่ยนหลัง Preview แล้วปฏิเสธทั้งชุด และ `search_api` อ่านราคาใหม่ได้ |
| Frontend `npm test`, Backend `npm run test:docker` | 29/29 และ 11/11 |

## สาธิตและงานถัดไป

ใช้ [คู่มือ API และฐานทดสอบ](../console-price-sync.md) หรือรัน native suite เพื่อเห็นราคา Article `100000` จาก `1890.00` เป็น `1990.00` หลังยืนยัน ข้อมูลของสินค้าที่ไม่อยู่ในไฟล์คงเดิม

ชุดนี้ใช้ฐานชั่วคราว หน้า Console จะเชื่อม API ใน Commit 54
