# Commit 59 — แยกประเมินอันดับสินค้าและการหาหมวด

- วันที่อัปเดต: 10 ธันวาคม 2569
- สถานะ: ผ่านตรวจในเครื่อง — พร้อม review
- ประเภท: ทดสอบคุณภาพการค้นหา
- Parent Git hash: `bb2fd62f77492e08fb9627c34683e778c63127f9` (`feature/search-dev-console`)
- ชื่อ commit: `test(search): evaluate category resolution separately from product ranking`

## สิ่งที่เปลี่ยน

- CLI รับ `--category-url` เพิ่มจาก keyword และ product hybrid รายงานผลแยกตาม development/holdout, tag และประเภทตัวเลือกหมวด แยกกรณีที่ควรถามเพิ่ม ขอบเขตหมวดที่ตรง และหมวดที่ระบบเสนอ
- การเปรียบเทียบอันดับใช้เฉพาะคู่ที่ประเมินได้ในเซตหมวดเดียวกันและเปิด product hybrid จริง แยกคู่ที่เปลี่ยนขอบเขตและไม่นับ keyword fallback เป็นผลจากเวกเตอร์
- เพิ่มคำค้นสาธิตภาษาไทย/อังกฤษ 10 กรณี แบ่ง development 5 และ holdout 5 กำหนดเฉลยจาก taxonomy ของฐานทดสอบก่อนรัน

## ผลตรวจ

| การตรวจ | ผล |
|---|---|
| Backend `npm run typecheck`, `npm run build`, `npm test` | ผ่าน; tests 1,321 รายการ ข้าม 2 native opt-in ตามค่าเริ่มต้น |
| Ranking regression เดิม | 139/139 กรณีต่อโหมด keyword และ hybrid ในฐาน fixture |
| ชุดหาหมวดใหม่ | ผ่านเฉลยสถานะและขอบเขต 10/10 ต่อโหมด keyword, hybrid และ category semantic; ใน 4 กรณีที่มีเฉลยคำแนะนำ ทั้ง keyword และ category semantic ติด 5 อันดับแรก 4/4 (holdout 2/2) |
| CLI และเมตริก | เทียบ 3 endpoint บน loopback ได้ ปฏิเสธพอร์ตซ้ำ และทดสอบว่ากรณี transport error, หมวดเปลี่ยน หรือผล fallback ไม่ถูกนับเป็นผลดีขึ้น |

## ขอบเขต

ผลชุดนี้วัดในฐาน fixture ที่ใช้เวกเตอร์จำลอง ไม่มีคำค้นหรือเฉลยใหม่จากผู้ใช้จริง จึงยังสรุปคุณภาพของโมเดลจริงหรือความพึงพอใจของผู้ใช้ไม่ได้ [ผลแค็ตตาล็อกเดิม](../search-evaluation-results.md) เก็บไว้เป็นหลักฐานแยก หากมีคำค้นจริงในภายหลัง ใช้ [คู่มือประเมิน](../search-evaluation.md) กำหนดเฉลยก่อนรัน งานถัดไปคือ Commit 60: Compose และการทดสอบ deployment ในเครื่อง
