# ประวัติคำขอและตัวชี้วัด Search

เมื่อเปิดทั้ง Public Search API และฐาน Console ระบบจะเขียน telemetry ลงฐาน `search_console` เท่านั้น ต้อง apply Console migrations ถึง `0005_search_execution_trace` ก่อนจึงเก็บได้ ฝั่ง Public Search ยังตอบตามปกติหากไม่มี migration หรือฐาน Console ใช้ไม่ได้

## ข้อมูลที่บันทึก

- เก็บ `POST /api/search` และ `GET /api/products/:article_id` ที่ผ่าน Bearer auth เป็น `source: "public"` และ `POST /admin/api/v1/playground/search` ที่ผ่าน Console session, Origin และ CSRF เป็น `source: "playground"` รวมข้อผิดพลาดหลัง auth; ไม่เก็บ health, unknown routes หรือคำขอที่ auth ไม่ผ่าน
- ประวัติผูกด้วย `X-Request-ID` ที่เซิร์ฟเวอร์สร้าง เก็บชื่อ route คงที่ เวลา UTC, ระยะเวลาที่ Fastify วัดได้, HTTP status และผลตามสัญญา `v1` ที่รู้จัก เมื่อผู้เรียกตัดการเชื่อมต่อ เก็บ `499 client_disconnected` เป็นค่าใน telemetry เท่านั้น ไม่ได้ส่ง HTTP 499 และไม่มี response capture
- Capture คือ **สรุปแบบ allowlist** (`capture: "redacted"`) เช่น มี query หรือไม่ จำนวนตัวกรอง ผลใช้ semantic หรือไม่ และจำนวนผลลัพธ์ ไม่มีข้อความคำค้น, ค่า filter, คำเตือนดิบ, ข้อมูลสินค้า, Article ID ใน URL, IP, query string, headers, cookies หรือ credentials ถ้า request ไม่ผ่าน validation หรือไม่มี JSON body ที่สรุปได้ ให้เก็บ `NULL` สำหรับ request summary
- DB จำกัดขนาดแต่ละ summary ที่ 2 KiB เก็บประวัติล่าสุด **200 รายการ** และไม่เกิน **24 ชั่วโมง** ล้างข้อมูลตอนเขียน, ตอนเริ่ม runtime และทุกนาทีขณะเปิดโปรเซส ถ้าโปรเซสหยุด จะล้างเมื่อเริ่มทำงานใหม่

## การบันทึกและ metrics

งานเขียนแยกจากการตอบ API มี writer ครั้งละหนึ่งงาน คิวรอสูงสุด 64 events และเขียนครั้งละไม่เกิน 16 events เมื่อคิวเต็ม ระบบทิ้ง event ใหม่ เมื่อเขียนล้มเหลว ระบบทิ้ง batch และคิวที่ค้าง แล้วเว้น 5 วินาทีก่อนยอมรับงานใหม่ ไม่ replay และไม่บล็อก Search ตอน shutdown ทิ้งคิวที่เหลือและรอเฉพาะงานเขียนที่กำลังทำ

`search_console.search_metric_minutes` รวมเฉพาะคำขอที่บันทึกสำเร็จแยกตามนาที, route, HTTP status class และช่วง latency มีจำนวนคำขอ, ผลรวม/ค่าสูงสุดของ latency และจำนวนผลค้นที่ระบุ `semantic_available: true` ค่า class `0` หมายถึง client disconnect ส่วน class อื่นคือเลขหลักร้อยของ HTTP status ขอบช่วง latency เป็นมิลลิวินาที `10, 25, 50, 100, 250, 500, 1000, 5000, 15000` (ขอบล่างรวม ขอบบนไม่รวม; bucket `0` คือเวลาต่ำกว่า 10 ms) Metrics เก็บแยกจากเพดาน 200 รายการ ล้างตามนาทีในหน้าต่าง 24 ชั่วโมง และ commit พร้อม history

Metrics รวมเฉพาะ `source: "public"` และเป็นแบบ best effort อาจต่ำกว่าปริมาณคำขอจริงเมื่อมีการทิ้ง event ไม่ใช่ตัวนับสำหรับ billing หรือ SLA ผู้ดูแลอ่าน metrics/logs และรับ SSE ได้ตาม [Console Monitoring API](console-monitoring.md)

Search และ Playground ที่ถึงขั้น execution สามารถมี [Pipeline/Ranking trace](console-search-trace.md) ภายใต้ Request ID และ retention เดียวกัน

## สาธิตบนฐานชั่วคราว

จาก `Search-System/`:

```bash
node --import tsx --test tests/search-telemetry.test.ts
CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts
```

ชุดแรกทดสอบ correlation, redaction, คิวล้น, writer ล่ม และการตัดการเชื่อมต่อ ชุด native แสดงว่าเมื่อบันทึกคำขอ Search 220 รายการ ประวัติเหลือ 200 แต่ aggregate ยังนับ 220 และการล้างตามอายุทำงานกับ PostgreSQL จริง
