# Console Catalog API v1

เส้นทางใต้ `/admin/api/v1/catalog` เป็น `GET` สำหรับผู้ดูแลที่มี Console session คำตอบ JSON มี `version`, `request_id` (ตรง `X-Request-ID`) และ `status` ใช้ฐานสินค้าและ role `search_api` ที่ตรวจ identity เมื่อเริ่มอ่านแต่ละครั้ง แต่ละคำขอใช้ read-only repeatable-read snapshot ภายใต้ deadline เดิม

| GET | ผลลัพธ์ |
|---|---|
| `/products` | `items` สินค้า published เรียงตาม Article ID; ชื่อ, รุ่น, หมวด, แบรนด์, `price_decimal`, สกุลเงิน และเครื่องหมาย mock |
| `/product-readiness` | จำนวนสินค้า published แยกตามสถานะ และรายการของสถานะที่เลือก สำหรับแท็บ **Transformation → ความพร้อมของสินค้า** |
| `/products/:article_id` | `item` รายละเอียดสินค้า published รวม specs, features และเนื้อหาจาก repository เดิม |
| `/categories` | `items` ข้อมูลหมวดและ parent เรียงตาม Category ID |
| `/categories/:category_id` | `item` มี metadata, `path` จากรากถึงหมวดที่เลือก, จำนวนลูกตรง (`children`), จำนวนหมวดใบ (`leaf_categories`), ยอดสินค้าตรงหมวด (`direct_products`) และยอด published ในขอบเขตหมวดใบที่ Search ใช้ (`scoped_products`) |
| `/products/:article_id/document`, `/categories/:category_id/document` | `document` ที่จัดเก็บไว้: keyword text ของสินค้า, embedding text, hash เต็ม, template version และ `updated_at` |
| `/products/:article_id/embedding`, `/categories/:category_id/embedding` | `embedding` สถานะเทียบกับ profile ที่ Search ใช้ พร้อม metadata ของ model และแถวที่เก็บจริง |

### ตัวกรองและการแบ่งหน้า

- `/products`: `q` ค้น substring จาก Article ID, ชื่อ และรุ่น (ไม่สนตัวพิมพ์เล็ก/ใหญ่); `category_id`, `brand_id`, `min_price`, `max_price` กรองร่วมกันได้ ราคาเป็นทศนิยมและรวมขอบทั้งสอง `include_descendants=true` ต้องมี `category_id` และใช้ขอบเขตหมวดใบเดียวกับ Search; ค่าเริ่มต้นคือหมวดตรง
- `/categories`: `q` ค้น ID หรือชื่อ; `parent_id=root` เลือกหมวดราก หรือส่ง Category ID เพื่อดูลูกตรง
- ทั้งสองรายการรองรับ `limit` 1–100 (ค่าเริ่มต้น 25) และ keyset `after` ส่งค่า `next_after` กลับในหน้าถัดไปโดยคงตัวกรองเดิม `next_after: null` หมายถึงหมดหน้า รายการว่างสำเร็จได้ `200` กับ `items: []`
- `/product-readiness` รับ `state` (`document_missing`, `embedding_missing`, `stale`, `ready`), `limit` และ Article ID `after` จำนวนใน `counts` เป็นยอดรวมแต่ละสถานะจาก snapshot เดียวกับรายการ เมื่อไม่ได้ตั้งโมเดลหรือ profile ไม่ตรง active model จะส่ง `counts: null` แทนยอดศูนย์

Article ID ที่ไม่พบและ draft ตอบ `404 not_found` เหมือนกันทั้งสามปลายทางของสินค้า หมวดเป็นโครงสร้าง catalog จึงแสดงหมวดที่ยังไม่มีสินค้าด้วย `document: null` หมายถึง entity มีอยู่แต่ยังไม่มีเอกสาร Category document ไม่มี keyword text แยก จึงคืน `keyword_text: null` ข้อความเอกสารแต่ละช่องตัดที่ 16,000 ตัวอักษรและระบุ `truncated`

### สถานะ embedding

`expected_profile` มี Model ID, dimensions, configuration hash และ artifact SHA-256 ของ runtime สำหรับ entity ชนิดนั้น `fresh` ต้องใช้ model ที่ active และตรง profile, hash และ template version ตรงเอกสารปัจจุบัน และเวกเตอร์พร้อมที่มีมิติและ norm ตามสัญญาเดิม API แสดง `stored_status`, `stored_dimensions`, hash/template และ `embedded_at` สำหรับตรวจเทียบ ไม่คืน vector, model settings, lease หรือ error message ดิบ

| สถานะ | ความหมาย |
|---|---|
| `not_configured` | ไม่มี semantic profile ที่ runtime เปิดใช้อยู่สำหรับชนิดนี้ |
| `model_unavailable` | ไม่พบ model ที่เปิดใช้และตรงกับ profile |
| `document_missing`, `missing` | ไม่มีเอกสาร หรือยังไม่มีแถว embedding สำหรับ model นั้น ตามลำดับ |
| `fresh`, `stale` | พร้อมและตรงกับข้อมูลปัจจุบัน หรือหลักฐาน/สภาพเวกเตอร์ไม่ตรง |
| `pending`, `failed` | แถวที่ตรงเอกสารอยู่ในสถานะเหล่านี้ |

`400 invalid_request` คือรูปแบบ/ตัวกรองไม่ถูกต้อง, `401 unauthorized` คือไม่มี Console session ที่ใช้ได้, `503 catalog_unavailable` คืออ่านฐานสินค้าไม่ได้หรือไม่เปิด `DATA_SOURCE=postgres` ส่วน `503 console_unavailable` คือยืนยัน session ในฐาน Console ไม่ได้

ใช้ migration `0011_console_catalog_inspection` กับ **ฐานสินค้า** ก่อนใช้ category document และ embedding API; ledger ฝั่ง Console ไม่เปลี่ยน ฟังก์ชัน SQL ใหม่ให้เฉพาะ `catalog_search_reader` และไม่เพิ่มสิทธิ์อ่านตารางเวกเตอร์โดยตรง

แท็บความพร้อมของสินค้าต้องมี migration `0013_console_product_readiness` ที่ **ฐานสินค้า** เช่นกัน สถานะเทียบกับโมเดลสินค้าที่ Search ใช้ รายการพร้อมหมายถึงเวกเตอร์ของสินค้านั้นพร้อม ส่วน Hybrid ยังตรวจความครบของสินค้าทั้งขอบเขตคำค้นตามเดิม

### สาธิตจาก fixtures

จาก `Search-System/`:

```bash
node --import tsx --test tests/hybrid-alternatives.test.ts
CONSOLE_DB_TEST_NATIVE=1 node --import tsx --test tests/console-database-native.test.ts
```

ชุดแรกใช้ SQL/RLS และ pgvector fixture ตรวจ pagination, published visibility, descendant counts และ freshness ชุด native ตรวจว่าการอ่านผ่าน Console หยุดเมื่อ role จริงผิดเงื่อนไข และกลับมาได้เมื่อคืนสิทธิ์
