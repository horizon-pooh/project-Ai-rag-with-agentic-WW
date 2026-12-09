# Console Search Trace v1

`GET /admin/api/v1/logs/:request_id/trace` ใช้ Console session เพื่ออ่าน Pipeline/Ranking ของคำขอ Search หรือ Playground ที่ยังอยู่ในประวัติ `request_id` ใน envelope คือ ID ของคำขออ่าน trace ส่วน `search_request_id` คือ ID ของ Search ต้นทาง

| HTTP / capture | ความหมาย |
|---|---|
| `200 captured` | มี trace ของขั้นตอนที่รันจริง อาจเป็น trace บางส่วนหากคำขอหยุดก่อนจบ |
| `200 not_captured` | มีประวัติ Search แต่ไม่มี trace เช่น รายการเก่าหรือ JSON ไม่ผ่าน validation ก่อนถึง handler |
| `200 not_applicable` | รายการอ่านรายละเอียดสินค้าไม่มี Pipeline/Ranking |
| `404 not_found` | ไม่พบประวัติที่ยังอยู่ใน retention |
| `401 unauthorized`, `503 console_unavailable` | เซสชันใช้ไม่ได้ หรืออ่านข้อมูล Console ไม่ได้ตามลำดับ |

### โครง trace

- `stages` แสดงชื่อขั้นตอนที่เริ่มจริง จำนวนครั้ง `calls`, จำนวนที่ล้มเหลว `failed` และจำนวนที่ยังไม่จบตอนบันทึก `incomplete` เวลาคือผลรวมของครั้งที่จบแล้วเป็นมิลลิวินาที การเตรียม embedding อาจเลือก fallback โดยไม่เรียกโมเดล จึงใช้ชื่อ `category_preparation` / `product_preparation` ขั้นที่ไม่ได้รันจะไม่ปรากฏ
- `ranking_function` คือชื่อ SQL entry point ที่ส่งคำสั่งจริง (ถ้าคำสั่งล้มเหลวยังเห็นชื่อและ stage ที่ล้มเหลว) ส่วน `engine` คือ engine ที่ SQL ส่งผลกลับมา ทั้งสองค่าอาจต่างกันเมื่อ SQL hybrid fallback เป็น keyword `fallback` คือรหัสเหตุผลจากรายการที่กำหนดไว้; `null` หมายถึงไม่มีเหตุผลที่บันทึกไว้
- `category_status`, `filter_status`, `counts` และ `semantic_available` มาจากผลของ execution นั้น `null` หมายถึงไม่มีหลักฐานสำหรับค่านั้น ยอด features/specs เป็นผลรวมที่ resolve ได้ทุก branch จึงอาจนับ selector เดียวกันในหลายหมวด
- `ranking` เก็บผลตามลำดับที่ SQL คืนมาสูงสุด 10 รายการแรกของหน้าคำขอนั้น พร้อม Article ID, match tier, keyword/vector/RRF และยอดเงื่อนไขที่ไม่ตรงหรือไม่ทราบ คะแนนหรืออันดับที่ไม่มีจะแสดง `null`
- `eq` เก็บหลักฐานการ resolve เงื่อนไข `eq` จาก SQL สูงสุด 12 รายการ: category/attribute ID, ประเภทข้อมูล, วิธีจัดการหน่วย และ epsilon เมื่อมี หลักฐานนี้ยืนยันว่า SQL resolve เงื่อนไขใด ไม่ได้ยืนยันว่าแต่ละสินค้าตรงเงื่อนไขนั้น `eq_status` แยก `resolved_by_sql`, `not_applicable` และ `not_captured`; `truncated: true` หมายถึงตัดรายการ ranking หรือ eq ตามเพดาน

Trace ใช้คิวแบบ best effort และ retention เดียวกับ request history (ล่าสุด 200 รายการ ไม่เกิน 24 ชั่วโมง) ฐานจำกัด trace ต่อแถวที่ 16 KiB ไม่เก็บคำค้นดิบ, ค่า filter, label สินค้า, vector, SQL parameters หรือข้อความข้อผิดพลาดดิบ Trace อยู่ใน endpoint นี้เท่านั้น ไม่แนบใน Search JSON v1, `/logs` หรือ SSE

ต้อง apply Console migration `0005_search_execution_trace` ก่อนใช้กับฐาน Console รายการเดิมมี `trace: null`

### สาธิตจาก fixture

จาก `Search-System/`:

```bash
node --import tsx --test tests/tool-api.test.ts tests/hybrid-alternatives.test.ts
CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts
```

ชุด SQL fixtures แสดงอันดับ Hybrid/RRF จริง, fallback เมื่อ provider ใช้ไม่ได้ และ `eq` จาก SQL โดยเทียบกับผล Public Search เดิม ชุด native แสดงการอ่าน trace และสถานะ capture ด้วย Request ID จากฐานชั่วคราว
