# Console API จัดการฉบับร่าง Configuration

ใช้ฐาน `search_console` ที่ลง migration `0008_configuration_drafts` แล้ว ทุกคำขอใช้ Console session และ `POST` ต้องส่ง `Origin` ให้ตรงกับ Console พร้อม `X-CSRF-Token` ของ session คำตอบใช้ `Cache-Control: no-store` และมี `request_id` ตรงกับ `X-Request-ID`

## ค่าและขอบเขต

| ฟิลด์ใน `settings` | ช่วงจำนวนเต็ม | ตัวอ่านค่าในระบบ | วิธีนำไปใช้ในชุดถัดไป |
|---|---:|---|---|
| `catalog_pool_max` | 1–5 | `SEARCH_DATABASE_POOL_MAX` | controlled restart |
| `query_cache_ttl_ms` | 1–300,000 ms | `SEARCH_QUERY_CACHE_TTL_MS` | rebuild runtime |
| `query_cache_max_entries` | 1–1,024 | `SEARCH_QUERY_CACHE_MAX_ENTRIES` | rebuild runtime |

`effective` คือข้อมูลที่โปรเซส API อ่านตอนเริ่มทำงาน หากไม่มี pool หรือ cache ที่โปรเซสจัดการเอง `values` ในส่วนที่เกี่ยวข้องจะเป็นค่าเริ่มต้นของระบบ ให้ดู `managed_catalog` และ `query_cache_enabled` ประกอบ (`null` หมายถึงไม่มี cache ที่อ่านค่าจาก configuration ของโปรเซส) สถานะ Search และโปรไฟล์โมเดลอ่านได้อย่างเดียว นโยบาย worker และประวัติยังควบคุมจากการตั้งค่าระบบ

API แสดงเฉพาะสถานะ credential ว่าตั้งค่าแล้วหรือยัง ไม่คืนรหัสผ่าน token หรือ URL ฐานข้อมูล โมเดลที่ไม่ได้ใช้จะไม่รายงาน API key ว่าตั้งค่าแล้ว

## เส้นทาง

ทุกเส้นทางต่อจาก `/admin/api/v1/configuration`

| Method | Path | JSON body | ผล |
|---|---|---|---|
| GET | `/` | — | `effective`, metadata `fields`, `active`, `draft`, `diff`, `matches_effective` |
| GET | `/versions` | — | ประวัติสูงสุด 50 รายการ เรียงจากใหม่ไปเก่า ส่ง `?before=<next_before>` เพื่อเปิดหน้าถัดไป |
| POST | `/drafts` | `{}` | เปิดฉบับร่างจาก `active` ครั้งแรกจะสร้าง baseline จากค่าของโปรเซส |
| POST | `/drafts/:id/edit` | `{ "revision": 1, "settings": { ... } }` | แทนที่ค่าครบทั้งสามฟิลด์ เพิ่ม revision และล้างผลตรวจเดิม |
| POST | `/drafts/:id/validate` | `{ "revision": 2 }` | ตรวจช่วงและ diff ผลอยู่ที่ `draft.validation` หากผ่านจะสร้างเวอร์ชัน immutable หนึ่งรายการต่อ revision |
| POST | `/drafts/:id/discard` | `{ "revision": 2 }` | ปิดฉบับร่าง โดยประวัติเวอร์ชันเดิมยังอยู่ |
| POST | `/versions/:id/restore` | `{}` | คัดลอกค่าของเวอร์ชันมาเป็นฉบับร่างใหม่ พร้อม `restored_from` และยังไม่ผ่านการตรวจ |

ก่อนเปิดฉบับร่างครั้งแรก `active` เป็น `null`; การอ่านอย่างเดียวไม่สร้าง baseline มีฉบับร่างร่วมได้หนึ่งรายการ หากมีฉบับร่างอยู่แล้ว หรือ `id`/`revision` ไม่ตรง จะได้ `409 configuration_conflict` ให้โหลด workspace ล่าสุดก่อนทำต่อ เวอร์ชันต้นทางที่ไม่พบให้ `404 not_found`

ค่าที่ออกนอกช่วงของฟิลด์แต่ยังอยู่ในขอบเขต schema ของฉบับร่างเก็บไว้ตรวจได้ ผลตรวจไม่ผ่านคืน `200` พร้อม `ok: false` และรหัส `out_of_range`, `no_changes` หรือ `effective_drift` ส่วน JSON ผิด schema เช่น ส่งรหัสผ่านมาใน `settings` หรือส่งตัวเลขเป็นข้อความ จะได้ `400 invalid_request`

การตรวจ การบันทึกเวอร์ชัน และการ restore ไม่เปลี่ยนค่า `active` หรือค่าของโปรเซสที่ทำงานอยู่ ระบบจะเชื่อมการนำเวอร์ชันไปใช้ใน Commit 57
