# Commit 46 — หน้า Products & Categories

- วันที่อัปเดต: 9 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่องและ Chromium — พร้อม review
- ประเภท: Frontend
- Parent Git hash: `5d5c5e6b175068aa8fb26f11162c2c7980ca5369` (`feature/search-dev-console`)
- ชื่อ commit: `feat(console): connect products and categories to catalog APIs`

## เป้าหมาย

ทำ Commit 46 ตาม [แผนหลัก](../dev-console/commit-roadmap-th.md) ให้ผู้ดูแลเปิดสินค้า หมวด เอกสารค้นหา และสถานะ Embedding จาก API ของ Commit 45 ผ่าน session gate เดิม

## งานที่ทำ

| ไฟล์ | สิ่งที่เปลี่ยน | ผลที่ผู้ใช้เห็น |
|---|---|---|
| `frontend/src/catalog.tsx`, `frontend/src/catalog-location.ts`, `frontend/src/app.tsx` | เชื่อมรายการสินค้า/หมวด ตัวกรอง การแบ่งหน้า และ detail ผ่าน `/catalog` | เปลี่ยนจากหมวดเป็นรายการสินค้าและกลับจากรายละเอียดโดยคงตัวกรอง |
| `frontend/src/catalog-details.tsx`, `frontend/src/console-catalog-api.ts` | อ่านรายการและรายละเอียดผ่าน session พร้อมแยก document/embedding เป็นมุมมองอิสระ | เห็น path และยอดหมวด รายละเอียดสินค้า ข้อความเอกสาร และข้อมูล freshness โดยไม่ตีค่า `false` หรือ `0` เป็นไม่ทราบ |
| `frontend/src/i18n.ts`, `frontend/src/styles.css` | เพิ่มคำแปลและรูปแบบให้ใช้ได้บนหน้าจอแคบ | อ่าน hash ยาวและสลับมุมมองได้โดยไม่ล้นแนวนอน |
| `frontend/tests/console-catalog.test.ts`, `frontend/README.md` | ตรวจ URL และความแตกต่างของค่าที่ไม่มี/ไม่พบ/อ่านไม่ได้ | ยืนยันตัวกรองและค่าที่แสดงด้วย fixture |

## ผลตรวจ

| คำสั่งหรือกรณีทดสอบ | ผลจริง | สภาพแวดล้อม |
|---|---|---|
| Frontend `npm run typecheck`, `npm test`, `npm run build` | ผ่าน 25/25 และ build ผ่าน | Node 24, Vite |
| Backend `npm test` | ผ่าน 1,310; ข้าม 2 ชุด native opt-in | HTTP fixtures, PGlite/pgvector |
| Chromium: หมวด → สินค้า → รายละเอียด → กลับรายการ | คง `BR0001`, ช่วงราคา 0–100 และรวมหมวดย่อย; แสดง `false`, `0`, `null` ต่างกัน; เปิด document และ embedding ได้ | Vite, Fastify และ catalog fixture บน loopback |
| Chromium: จอแคบ | เปิด deep link ของ Embedding ในกรอบ 390 px ไม่ล้นแนวนอน | Chromium และ fixture เดิม |

## การสาธิตให้อาจารย์

เปิด Products & Categories เลือกหมวดแม่แล้วกด **ดูสินค้า** เพิ่มตัวกรองแบรนด์หรือราคา เปิดรายละเอียดสินค้าและสลับไปดู **เอกสารค้นหา** กับ **สถานะ Embedding** จากนั้นกด **กลับรายการ** เพื่อดูตัวกรองเดิม วิธีตั้งค่าฐานทดสอบอยู่ใน [คู่มือ frontend](../../frontend/README.md#products--categories)

## งานค้างและชุดถัดไป

- Browser smoke ใช้ fixture บนเครื่อง ยังไม่ได้ deploy หรือทดสอบกับแค็ตตาล็อกจริง
- Commit 47 เพิ่ม durable jobs/worker ตาม roadmap
